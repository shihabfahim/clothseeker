"""Local virtual try-on for the worker: CatVTON on this machine's GPU (Apple MPS) or CPU.

Started and fed by lib/ai/providers/tryon-local.ts. Loads the model once, then answers one request per line:

  stdin   {"id": "...", "person": "<png>", "mask": "<png>", "garment": "<png>", "out": "<png>",
           "steps": 8, "width": 384, "height": 512, "seed": 42,
           "sampler": "lcm" | "unipc" | "ddim" (optional, default "ddim"),
           "guidance": 2.0 (optional, default 2.5: how strongly the garment is followed),
           "guided": 1 (optional, default 1: the share of the steps that compare with and without the garment)}
  stdout  {"ready": true}                       once, after loading
          {"id": "...", "ok": true, "ms": 81234}
          {"id": "...", "ok": false, "error": "OUT_OF_MEMORY" | "INVALID_REQUEST" | "FAILED"}

The person picture and mask are already cropped to width:height; the garment is padded with white.
Only safetensors are loaded (never pickles), from the folder `pnpm tryon:setup` fills and checks.
Nothing is logged except these lines; images and paths never reach stderr.

The method (garment and person side by side in one inpainting UNet, cross-attention skipped, fine-tuned
self-attention) is CatVTON's (Chong et al., 2024). The try-on weights are CC BY-NC-SA 4.0: non-commercial.

The "lcm" sampler adds the LCM-LoRA (Luo et al., 2023) to the UNet: a small set of weight changes that
lets it finish in 8 steps instead of 20 or more. They're added when a request asks for "lcm" and taken
out again when one asks for another sampler.
"""

import copy
import json
import math
import os
import sys
import time

import numpy as np
import torch
from diffusers import AutoencoderKL, DDIMScheduler, LCMScheduler, UNet2DConditionModel, UniPCMultistepScheduler
from diffusers.models.attention_processor import SlicedAttnProcessor
from PIL import Image
from safetensors.torch import load_file

WEIGHTS = sys.argv[1]
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"
DTYPE = torch.float16 if DEVICE == "mps" else torch.float32
GUIDANCE = 2.5
VAE_ON_GPU = DEVICE == "mps"  # see `Pictures`
VAE_MEMORY = 0.7  # the GPU memory cap while the VAE works, as a share of what macOS recommends (see `Pictures`)
# How much room the Mac has (set by lib/ai/providers/machine.ts). "tight" (8 GB) slices attention one head
# at a time and empties the GPU's cache before every step; "roomy" (16 GB or more) runs attention whole and
# keeps the cache. The arithmetic is the same, so the pictures are too; only the speed differs. The image
# encoder/decoder works the same way on both (see `Pictures`).
ROOMY = os.environ.get("CLOTHSEEKER_MODEL_MEMORY") == "roomy"
ATTENTION_SLICE = 8 if ROOMY else 1  # heads at a time (the UNet has 8)
ATTENTION_WEIGHTS = "CatVTON/dresscode-16k-512/attention/model.safetensors"  # trained at 512x384, the size we run at
FEW_STEP_WEIGHTS = "lcm-lora-sdv1-5/pytorch_lora_weights.safetensors"


class SkipCrossAttention:
    """There's no text: cross-attention passes its input straight through (as the weights were trained)."""

    def __call__(self, attn, hidden_states, encoder_hidden_states=None, attention_mask=None, temb=None, *args, **kwargs):
        return hidden_states


def load():
    unet = UNet2DConditionModel.from_pretrained(
        os.path.join(WEIGHTS, "stable-diffusion-inpainting"), subfolder="unet", variant="fp16", torch_dtype=DTYPE, use_safetensors=True
    )
    # Self-attention a few heads at a time: person + garment is a long sequence, and on an 8 GB Mac the
    # full score matrix wouldn't fit next to the weights (one head at a time there).
    unet.set_attn_processor({name: (SlicedAttnProcessor(ATTENTION_SLICE) if name.endswith("attn1.processor") else SkipCrossAttention()) for name in unet.attn_processors})
    attn1 = [module for name, module in unet.named_modules() if name.endswith("attn1")]
    for block in attn1:
        # Half-precision scores overflow on these sequences: score and softmax in float32.
        block.upcast_attention = True
        block.upcast_softmax = True
    # The try-on weights replace every self-attention layer; they're stored by position (8 apart).
    state = load_file(os.path.join(WEIGHTS, ATTENTION_WEIGHTS))
    for key, tensor in state.items():
        index, rest = key.split(".", 1)
        if int(index) % 8 != 0:
            raise ValueError("unexpected attention weights")
        target = attn1[int(index) // 8].get_parameter(rest)
        if target.shape != tensor.shape:
            raise ValueError("unexpected attention weights")
        with torch.no_grad():
            target.copy_(tensor.to(DTYPE))
    if len(state) != 80:
        raise ValueError("unexpected attention weights")
    unet = unet.to(DEVICE).eval()
    vae = AutoencoderKL.from_pretrained(os.path.join(WEIGHTS, "sd-vae-ft-mse"), torch_dtype=torch.float32, use_safetensors=True).eval()
    scheduler = DDIMScheduler.from_pretrained(os.path.join(WEIGHTS, "stable-diffusion-inpainting"), subfolder="scheduler")
    return unet, vae, scheduler


class FewSteps:
    """The LCM-LoRA: low-rank changes to 278 of the UNet's layers, added for the "lcm" sampler and removed for the others."""

    def __init__(self, unet):
        state = load_file(os.path.join(WEIGHTS, FEW_STEP_WEIGHTS))
        modules = {name.replace(".", "_"): module for name, module in unet.named_modules()}
        self.layers = []
        for key in state:
            if not key.endswith(".lora_down.weight"):
                continue
            base = key[: -len(".lora_down.weight")]
            module = modules.get(base[len("lora_unet_"):])
            down = state[key].float()
            up = state[base + ".lora_up.weight"].float()
            if module is None or not hasattr(module, "weight") or up.shape[0] != module.weight.shape[0]:
                raise ValueError("unexpected few-step weights")
            scale = float(state[base + ".alpha"]) / down.shape[0] if base + ".alpha" in state else 1.0
            self.layers.append((module, down, up, scale))
        if len(self.layers) != 278:
            raise ValueError("unexpected few-step weights")
        self.on = False

    @torch.no_grad()
    def set(self, on):
        if on == self.on:
            return
        for module, down, up, scale in self.layers:
            weight = module.weight
            delta = (up.flatten(1) @ down.flatten(1)) * scale
            if weight.dim() == 4:
                delta = delta.reshape(up.shape[0], down.shape[1], *down.shape[2:])
                if delta.shape[1] != weight.shape[1]:
                    # The inpainting UNet's first layer also takes the mask and the masked picture: only
                    # the channels of the picture being drawn change.
                    padded = torch.zeros(weight.shape, dtype=delta.dtype)
                    padded[:, : delta.shape[1]] = delta
                    delta = padded
            if delta.shape != weight.shape:
                raise ValueError("unexpected few-step weights")
            weight.add_(delta.to(weight.device, weight.dtype), alpha=1.0 if on else -1.0)
        self.on = on


class Pictures:
    """The image encoder/decoder (VAE). On Apple's GPU in half precision (2026-12-01): on the CPU it took about 19 s of
    each try-on, on the GPU about 4. Its copy goes onto the GPU only while it works and back to the CPU afterwards,
    so the UNet's steps keep all the memory they had. A whole picture needs about 1.35 GB of scratch, more than the
    memory cap (`PYTORCH_MPS_HIGH_WATERMARK_RATIO`) leaves beside the UNet's weights, so the cap is raised to
    `VAE_MEMORY` for those few seconds only, while the UNet is idle (the CPU path used as much memory itself, in
    float32). Tiles would have fitted under the cap, but they changed the picture: tiled encoding broke the garment.
    If the GPU still runs out, or half precision overflows, the CPU's float32 copy does the work."""

    def __init__(self, vae):
        self.cpu = vae
        self.gpu = copy.deepcopy(vae).to(dtype=DTYPE) if VAE_ON_GPU else None
        cap = os.environ.get("PYTORCH_MPS_HIGH_WATERMARK_RATIO")
        self.cap = float(cap) if cap else None

    def _run(self, work):
        if self.gpu is not None:
            torch.mps.empty_cache()  # what the UNet's last step left cached
            if self.cap is not None:
                torch.mps.set_per_process_memory_fraction(max(self.cap, VAE_MEMORY))
            try:
                return work(self.gpu.to(DEVICE))
            except RuntimeError as error:
                if "out of memory" not in str(error):
                    raise
            except FloatingPointError:
                pass
            finally:
                self.gpu.to("cpu")
                torch.mps.empty_cache()
                if self.cap is not None:
                    torch.mps.set_per_process_memory_fraction(self.cap)
        return work(self.cpu)

    def encode(self, x, generator):
        """Pixels (-1..1, on the CPU) to latents on DEVICE."""
        state = generator.get_state()

        def work(vae):
            generator.set_state(state)  # a retry on the CPU draws the same noise
            latents = vae.encode(x.to(vae.device, vae.dtype)).latent_dist.sample(generator=generator).float()
            if not torch.isfinite(latents).all():
                raise FloatingPointError("non-finite latents")
            return (latents * vae.config.scaling_factor).to(DEVICE)

        return self._run(work)

    def decode(self, latents):
        """Latents to pixels (-1..1), float32 on the CPU."""

        def work(vae):
            image = vae.decode((latents / vae.config.scaling_factor).to(vae.device, vae.dtype)).sample.float().cpu()
            if not torch.isfinite(image).all():
                raise FloatingPointError("non-finite picture")
            return image

        return self._run(work)


def picture(path, size, mode):
    image = Image.open(path)
    image.load()
    return image.convert(mode).resize(size, Image.LANCZOS)


@torch.no_grad()
def try_on(unet, pictures, scheduler, few_steps, request):
    size = (request["width"], request["height"])
    person = picture(request["person"], size, "RGB")
    mask = picture(request["mask"], size, "L")
    garment = picture(request["garment"], size, "RGB")

    def pixels(image):
        return torch.from_numpy(np.asarray(image, dtype=np.float32) / 127.5 - 1).permute(2, 0, 1)[None]

    def encode(x):
        return pictures.encode(x, generator)

    generator = torch.Generator("cpu").manual_seed(request["seed"])
    keep = torch.from_numpy((np.asarray(mask, dtype=np.float32) >= 128).astype(np.float32))[None, None]
    masked = encode(pixels(person) * (keep < 0.5))
    cond = encode(pixels(garment))
    mask_latent = torch.nn.functional.interpolate(keep.to(DEVICE), size=masked.shape[-2:], mode="nearest")
    # The person (to repaint) and the garment, stacked into one tall picture.
    inputs = [
        torch.cat([mask_latent, torch.zeros_like(mask_latent)], dim=-2),
        torch.cat([masked, torch.zeros_like(cond)], dim=-2),  # without the garment (guidance)
        torch.cat([masked, cond], dim=-2),
    ]
    latents = torch.randn(inputs[2].shape, generator=generator).to(DEVICE)
    # "lcm": 8 steps with the few-step weights in the UNet. UniPC (a multistep solver) gets in 20 steps
    # where DDIM needs 30 or more. Both keep the last steps' results, so each try-on gets its own.
    kind = request.get("sampler", "ddim")
    few_steps.set(kind == "lcm")
    on_cpu = kind != "ddim"
    sampler = LCMScheduler.from_config(scheduler.config) if kind == "lcm" else UniPCMultistepScheduler.from_config(scheduler.config) if kind == "unipc" else scheduler
    # Their own arithmetic runs on the CPU: UniPC solves a small linear system each step, which Apple's
    # GPU can't (the latents are tiny; only the UNet needs the GPU).
    sampler.set_timesteps(request["steps"], device="cpu" if on_cpu else DEVICE)
    guidance = request.get("guidance", GUIDANCE)
    latents = latents * sampler.init_noise_sigma
    # Guidance (comparing a pass without the garment) settles what is drawn in the early steps; the last
    # ones only sharpen it, so they can skip the second pass.
    guided = math.ceil(len(sampler.timesteps) * request.get("guided", 1))

    def predict(x, t, cond_input):
        return unet(torch.cat([x, inputs[0], cond_input], dim=1).to(DTYPE), t, encoder_hidden_states=None, return_dict=False)[0].float()

    for index, t in enumerate(sampler.timesteps):
        if DEVICE == "mps" and not ROOMY:
            torch.mps.empty_cache()
        x = sampler.scale_model_input(latents, t)
        with_garment = predict(x, t, inputs[2])
        if index < guided:
            # One pass at a time, with then without the garment: a batch of two was slower on the M1 (and
            # took 1 GB more).
            without = predict(x, t, inputs[1])
            noise = without + guidance * (with_garment - without)
        else:
            noise = with_garment
        if kind == "lcm":
            latents = sampler.step(noise.cpu(), t, latents.cpu(), generator=generator).prev_sample.to(DEVICE)
        elif kind == "unipc":
            latents = sampler.step(noise.cpu(), t, latents.cpu()).prev_sample.to(DEVICE)
        else:
            latents = sampler.step(noise, t, latents, eta=1.0, generator=generator).prev_sample
    if not torch.isfinite(latents).all():
        raise FloatingPointError("non-finite result")
    latents = latents.split(latents.shape[-2] // 2, dim=-2)[0]
    image = pictures.decode(latents)
    image = ((image[0].clamp(-1, 1) + 1) * 127.5).permute(1, 2, 0).round().byte().numpy()
    Image.fromarray(image).save(request["out"], format="PNG")


def valid(request):
    if not isinstance(request, dict) or not isinstance(request.get("id"), str):
        return False
    for key in ("person", "mask", "garment", "out"):
        if not isinstance(request.get(key), str) or not os.path.isabs(request[key]):
            return False
    for key, low, high in (("steps", 1, 100), ("width", 128, 1024), ("height", 128, 1366), ("seed", 0, 2**31 - 1)):
        if not isinstance(request.get(key), int) or not low <= request[key] <= high:
            return False
    if request.get("sampler", "ddim") not in ("ddim", "unipc", "lcm"):
        return False
    guidance = request.get("guidance", GUIDANCE)
    if isinstance(guidance, bool) or not isinstance(guidance, (int, float)) or not 1 <= guidance <= 5:
        return False
    guided = request.get("guided", 1)
    if isinstance(guided, bool) or not isinstance(guided, (int, float)) or not 0 < guided <= 1:
        return False
    return request["width"] % 8 == 0 and request["height"] % 8 == 0


def reply(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def main():
    unet, vae, scheduler = load()
    pictures = Pictures(vae)
    few_steps = FewSteps(unet)
    reply({"ready": True, "device": DEVICE})
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except ValueError:
            request = None
        if not valid(request):
            reply({"id": request.get("id") if isinstance(request, dict) and isinstance(request.get("id"), str) else None, "ok": False, "error": "INVALID_REQUEST"})
            continue
        start = time.time()
        try:
            try_on(unet, pictures, scheduler, few_steps, request)
            reply({"id": request["id"], "ok": True, "ms": round((time.time() - start) * 1000)})
        except RuntimeError as error:
            reply({"id": request["id"], "ok": False, "error": "OUT_OF_MEMORY" if "out of memory" in str(error) else "FAILED"})
        except Exception:
            reply({"id": request["id"], "ok": False, "error": "FAILED"})
        finally:
            # Between try-ons, the GPU's working memory goes back to the Mac (the weights stay loaded).
            if DEVICE == "mps":
                torch.mps.empty_cache()


if __name__ == "__main__":
    main()
