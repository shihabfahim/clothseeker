"""Step 3b: trains LiveRender (model.py) on the prepared crops (prepare.py), by distillation: the input is
the live mirror's frame, the target the teacher's (CatVTON's) photo of the same person in the same garment.

Runs on an NVIDIA GPU (Kaggle), Apple's GPU (MPS) or the CPU, whichever there is. Every tenth person is
held out (by id), so the reported numbers are on people the model never saw. Writes to --out:
  live-render.pt         the best weights so far (by held-out loss)
  samples-<step>.png     held-out examples: mirror frame | LiveRender | teacher
  log.jsonl              losses
and with --export, the browser's model: live-render.onnx (float32: float16 needs the GPU's optional
"shader-f16" feature, which many devices lack, and saved only ~4 ms a frame).

  python ml/live-render/train.py --data <data-dir> --out <dir> [--steps 20000] [--perceptual 0.1] [--warp] [--export]

--warp trains the model that moves the frame's pixels instead of repainting them (model.py), with a smoothness
loss on its flow (--smooth). Held-out checks also report `sharpness`: the output's fine detail inside the
garment against the teacher's (1 = as sharp, lower = blurred), because L1 alone rewards a blurred average.
"""

import argparse
import json
import math
import random
import time
import zlib
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from torch.utils.data import DataLoader, Dataset

from model import IN_CHANNELS, LiveRender, parameter_count

MODEL_W, MODEL_H = 192, 256
# prepare.py stores crops 1.5x the model's box; the model's own box is the middle two thirds.
INNER = 1 / 1.5


def held_out(pair: str) -> bool:
    """Every tenth person (by a hash of their id) is kept for measuring, never trained on."""
    return zlib.crc32(pair.split("-")[0].encode()) % 10 == 0


def to_tensor(array: np.ndarray) -> torch.Tensor:
    t = torch.from_numpy(array).float() / 255
    return t.unsqueeze(0) if t.ndim == 2 else t.permute(2, 0, 1)


def blur(x: torch.Tensor, k: int) -> torch.Tensor:
    return F.avg_pool2d(F.pad(x.unsqueeze(0), (k // 2,) * 4, mode="replicate"), k, 1).squeeze(0) if k > 1 else x


def shifted(x: torch.Tensor, dx: float, dy: float, scale: float) -> torch.Tensor:
    """x moved by (dx, dy) (shares of its size) and scaled about its centre: a previous frame of a moving person."""
    theta = torch.tensor([[1 / scale, 0, -2 * dx], [0, 1 / scale, -2 * dy]], dtype=x.dtype).unsqueeze(0)
    grid = F.affine_grid(theta, [1, *x.shape], align_corners=False)
    return F.grid_sample(x.unsqueeze(0), grid, padding_mode="border", align_corners=False).squeeze(0)


class Pairs(Dataset):
    def __init__(self, files: list[Path], train: bool):
        self.train = train
        self.items = []
        for file in files:
            with np.load(file) as z:
                self.items.append((z["frame"], z["cover"], z["target"]))

    def __len__(self) -> int:
        return len(self.items)

    def __getitem__(self, index: int):
        frame, cover, target = (to_tensor(a) for a in self.items[index])
        _, h, w = frame.shape
        if self.train:
            # Where the live mirror's box falls varies a little: scale and position.
            size = INNER * random.uniform(0.88, 1.12)
            cx, cy = 0.5 + random.uniform(-0.05, 0.05), 0.5 + random.uniform(-0.05, 0.05)
        else:
            size, cx, cy = INNER, 0.5, 0.5
        bw, bh = w * size, h * size
        x0, y0 = int(round(w * cx - bw / 2)), int(round(h * cy - bh / 2))
        x0, y0 = max(0, min(w - int(bw), x0)), max(0, min(h - int(bh), y0))

        def take(t: torch.Tensor) -> torch.Tensor:
            part = t[:, y0 : y0 + int(bh), x0 : x0 + int(bw)].unsqueeze(0)
            return F.interpolate(part, size=(MODEL_H, MODEL_W), mode="bilinear", antialias=True, align_corners=False).squeeze(0)

        frame, cover, target = take(frame), take(cover), take(target)
        if self.train:
            if random.random() < 0.5:
                frame, cover, target = frame.flip(-1), cover.flip(-1), target.flip(-1)
            # The room's light: the same for the frame and the teacher's photo.
            gain = random.uniform(0.75, 1.25)
            tint = torch.tensor([random.uniform(0.92, 1.08) for _ in range(3)]).view(3, 1, 1)
            gamma = random.uniform(0.85, 1.15)
            frame = (frame * gain * tint).clamp(0, 1) ** gamma
            target = (target * gain * tint).clamp(0, 1) ** gamma
            # Webcam noise on what the camera sees only.
            frame = (frame + torch.randn_like(frame) * random.uniform(0, 0.03)).clamp(0, 1)
            # The previous frame: none yet (the mirror's own frame), or LiveRender's earlier answer, which is
            # close to the target but from a moment ago (moved a little, softer, slightly off in colour).
            if random.random() < 0.35:
                previous = frame
            else:
                previous = shifted(target, random.uniform(-0.03, 0.03), random.uniform(-0.03, 0.03), random.uniform(0.97, 1.03))
                previous = blur(previous, random.choice([1, 3, 5]))
                previous = (previous * random.uniform(0.95, 1.05) + torch.randn_like(previous) * 0.01).clamp(0, 1)
        else:
            previous = frame
        return torch.cat([frame, cover, previous], 0), target, cover


class Perceptual(torch.nn.Module):
    """How different two pictures look to an image network (VGG16's early layers): rewards real texture."""

    def __init__(self):
        super().__init__()
        from torchvision.models import VGG16_Weights, vgg16

        layers = vgg16(weights=VGG16_Weights.IMAGENET1K_V1).features[:16].eval()
        for p in layers.parameters():
            p.requires_grad_(False)
        self.layers = layers
        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

    def forward(self, a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
        x, y = (a - self.mean) / self.std, (b - self.mean) / self.std
        loss = a.new_zeros(())
        for i, layer in enumerate(self.layers):
            x, y = layer(x), layer(y)
            if i in (3, 8, 15):
                loss = loss + F.l1_loss(x, y)
        return loss


def composite(model: torch.nn.Module, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    out = model(x)
    rgb, mask = out[:, :3], out[:, 3:4]
    return x[:, :3] * (1 - mask) + rgb * mask, mask


def gradients(x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    return x[..., :, 1:] - x[..., :, :-1], x[..., 1:, :] - x[..., :-1, :]


def sharpness(out: torch.Tensor, target: torch.Tensor, region: torch.Tensor) -> float:
    """Fine detail (gradient size) of out against target inside region: 1 = as sharp as the teacher."""
    ox, oy = gradients(out)
    tx, ty = gradients(target)
    rx, ry = region[..., :, 1:], region[..., 1:, :]
    detail_out = (ox.abs() * rx).sum() + (oy.abs() * ry).sum()
    detail_target = (tx.abs() * rx).sum() + (ty.abs() * ry).sum()
    return float(detail_out / detail_target.clamp_min(1e-6))


def psnr(a: torch.Tensor, b: torch.Tensor) -> float:
    return float(10 * torch.log10(1 / F.mse_loss(a, b).clamp_min(1e-8)))


def save_samples(path: Path, x: torch.Tensor, out: torch.Tensor, target: torch.Tensor, count: int = 6) -> None:
    rows = [torch.cat([x[i, :3], out[i], target[i]], dim=2) for i in range(min(count, len(x)))]
    grid = torch.cat(rows, dim=1).clamp(0, 1).mul(255).byte().permute(1, 2, 0).cpu().numpy()
    Image.fromarray(grid).save(path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--steps", type=int, default=20000)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--width", type=int, default=16)
    parser.add_argument("--perceptual", type=float, default=0.0, help="weight of the perceptual loss (0 = off)")
    parser.add_argument("--every", type=int, default=500, help="steps between held-out checks")
    parser.add_argument("--warp", action="store_true", help="move the frame's pixels (flow) instead of repainting them")
    parser.add_argument("--smooth", type=float, default=0.05, help="weight of the warp's smoothness loss")
    parser.add_argument("--export", action="store_true")
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu")
    files = sorted((args.data / "crops").glob("*.npz"))
    train_files = [f for f in files if not held_out(f.stem)]
    val_files = [f for f in files if held_out(f.stem)] or files[:4]
    if not train_files:
        # A tiny trial set where every person happens to be held out: train on everything (numbers mean little then).
        train_files = files
    if not train_files:
        raise SystemExit("no crops: run prepare.py first")
    args.out.mkdir(parents=True, exist_ok=True)
    log = (args.out / "log.jsonl").open("a")

    def note(record: dict) -> None:
        print(json.dumps(record), flush=True)
        log.write(json.dumps(record) + "\n")
        log.flush()

    train_set, val_set = Pairs(train_files, True), Pairs(val_files, False)
    loader = DataLoader(train_set, batch_size=args.batch, shuffle=True, drop_last=len(train_set) >= args.batch, num_workers=2 if device.type == "cuda" else 0, persistent_workers=device.type == "cuda")
    val_loader = DataLoader(val_set, batch_size=args.batch)
    model = LiveRender(width=args.width, block="plain", warp=args.warp, size=(MODEL_W, MODEL_H)).to(device)
    perceptual = Perceptual().to(device) if args.perceptual > 0 else None
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    schedule = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda s: min(1, (s + 1) / 500) * 0.5 * (1 + math.cos(math.pi * min(1, s / args.steps))))
    note({"msg": "train.start", "device": device.type, "train": len(train_set), "held_out": len(val_set), "params": parameter_count(model), "args": {k: str(v) for k, v in vars(args).items()}})

    def evaluate(step: int) -> float:
        model.eval()
        losses, baseline, scores, sharp, sharp_mirror = [], [], [], [], []
        with torch.no_grad():
            for i, (x, target, cover) in enumerate(val_loader):
                x, target = x.to(device), target.to(device)
                out, _ = composite(model, x)
                losses.append(F.l1_loss(out, target).item())
                baseline.append(F.l1_loss(x[:, :3], target).item())
                scores.append(psnr(out, target))
                region = (cover > 0.5).float().to(device)
                sharp.append(sharpness(out, target, region))
                sharp_mirror.append(sharpness(x[:, :3], target, region))
                if i == 0:
                    save_samples(args.out / f"samples-{step:06d}.png", x, out, target)
        model.train()
        loss = sum(losses) / len(losses)
        note({"msg": "train.held_out", "step": step, "l1": round(loss, 4), "l1_mirror": round(sum(baseline) / len(baseline), 4), "psnr": round(sum(scores) / len(scores), 2), "sharpness": round(sum(sharp) / len(sharp), 3), "sharpness_mirror": round(sum(sharp_mirror) / len(sharp_mirror), 3)})
        return loss

    best = math.inf
    step = 0
    started = time.time()
    while step < args.steps:
        for x, target, cover in loader:
            x, target = x.to(device), target.to(device)
            out, mask = composite(model, x)
            gx, gy = gradients(out)
            tx, ty = gradients(target)
            loss = F.l1_loss(out, target) + 0.5 * (F.l1_loss(gx, tx) + F.l1_loss(gy, ty))
            if perceptual is not None:
                loss = loss + args.perceptual * perceptual(out, target)
            if args.warp and model.last_flow is not None:
                fx, fy = gradients(model.last_flow)
                loss = loss + args.smooth * (fx.abs().mean() + fy.abs().mean()) * 100
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            schedule.step()
            step += 1
            if step % 100 == 0:
                note({"msg": "train.step", "step": step, "loss": round(loss.item(), 4), "mask": round(mask.mean().item(), 3), "lr": round(schedule.get_last_lr()[0], 6), "s": round(time.time() - started)})
            if step % args.every == 0 or step == args.steps:
                held = evaluate(step)
                if held < best:
                    best = held
                    torch.save(model.state_dict(), args.out / "live-render.pt")
            if step >= args.steps:
                break

    if args.export:
        model.load_state_dict(torch.load(args.out / "live-render.pt", map_location=device))
        export = model.cpu().eval()
        dummy = torch.rand(1, IN_CHANNELS, MODEL_H, MODEL_W)
        torch.onnx.export(export, (dummy,), args.out / "live-render.onnx", input_names=["input"], output_names=["output"], opset_version=17, dynamo=False)
        note({"msg": "train.exported", "file": str(args.out / "live-render.onnx"), "bytes": (args.out / "live-render.onnx").stat().st_size})
    note({"msg": "train.done", "best_held_out_l1": round(best, 4)})


if __name__ == "__main__":
    main()
