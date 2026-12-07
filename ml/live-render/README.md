# LiveRender: a realistic live mirror, on the device, for free

The live mirror ([docs/developers/live-try-on.md](../../docs/developers/live-try-on.md)) bends the garment's catalogue picture over the customer: live, but it looks pasted on. Photo-real live try-on (e.g. Decart's anywear) regenerates every frame with a large video model on datacenter GPUs, paid per second. LiveRender is the free version of that idea, scaled down: a **small network that repaints the garment area of each mirror frame so it looks worn**, running in the customer's browser (ONNX Runtime Web, WebGPU).

It is **trained by distillation**. The realistic but slow try-on model (CatVTON, about 50 s a photo on the Mac mini) is the teacher. The input is the mirror's own frame (camera plus garment overlay); the target is CatVTON's photo of the same person in the same garment. The network also gets its previous output, so frames stay consistent and don't flicker. See `model.py` for the inputs and outputs. Its output only replaces the garment area (a blend mask), so the face, hands and room stay the camera's own pixels.

This folder is **training code, never deployed**. Model files are generated outside the repo (it's on iCloud).

## Plan

| Step | What | Status |
|---|---|---|
| 1. Speed test | Untrained variants timed in Chrome on WebGPU and WebAssembly, next to the mirror's own models | **Done 2026-11-28: go, WebGPU only** |
| 2. Dataset | AI-generated people × our garments × poses: the mirror's frame (input) and CatVTON's photo (target) | **Tools done 2026-11-28; collecting** (400 people, 2,000 pairs) |
| 3. Train | On free GPU time (Kaggle), with frame-to-frame stability | **First run 2026-11-30: beat the mirror on L1 but blurred the garment (not shipped). Warp model built 2026-12-01; training** |
| 4. In the shop | A "Realistic" switch in the live mirror on WebGPU devices; the overlay stays the fallback | **Built and checked 2026-11-29; switched on when a trained model beats the plain mirror** |

## Setup

```bash
uv venv --python 3.11 ~/.cache/clothseeker/live-render/venv
uv pip install --python ~/.cache/clothseeker/live-render/venv/bin/python -r ml/live-render/requirements.txt
```

## Step 1: the speed test

```bash
cd ml/live-render && ~/.cache/clothseeker/live-render/venv/bin/python export_speed_models.py <out-dir>
cd ../.. && WEBGPU_ONLY=1 pnpm exec tsx ml/live-render/speed-test.ts <out-dir>
```

Untrained weights cost the same to run as trained ones. The test uses the shop's pinned ONNX Runtime Web in Chrome. Times are the median of 30 runs and include sending the input and reading the output back, as the mirror would.

**Results on the Mac mini (Apple M1, 8 GB, Chrome, 2026-11-28)**, ms per frame:

| | WebGPU | WebAssembly |
|---|---|---|
| Mirror body (RTMPose-s), every frame | 18 | 43 |
| Mirror outline (MODNet), every 2nd frame | 54 | 309 (the selfie model is used instead) |
| **LiveRender plain, width 16, fp16, 192×256 (1.22M parameters)** | **17.8** | |
| LiveRender plain, width 16, fp32, 192×256 | 21.6 | |
| LiveRender plain, width 32, fp16, 192×256 (4.89M) | 36.9 | |
| LiveRender plain, width 16, fp16, 256×352 | 31.5 | |
| LiveRender separable, width 16, fp16, 192×256 (0.15M) | 16.0 | 40 (fp32) |
| LiveRender separable, width 32, fp16, 192×256 (0.57M) | 27.1 | 102 (fp32) |
| LiveRender plain, width 48, fp16, 192×256 (11.0M) | 80.8 | |

What it shows:

- **The mirror already uses about 45 ms a frame** on WebGPU (body 18 ms, plus the outline's 54 ms every other frame). At 15 frames a second (67 ms a frame), LiveRender gets about 20 ms.
- **Plain 3×3 convolutions beat depthwise-separable ones on WebGPU.** Plain width 16 has 8× the parameters of separable width 16 (1.22M against 0.15M) at about the same time. That's the candidate: **plain, width 16, fp16, 192×256: about 18 ms**, so about 15 frames a second with everything else the mirror does.
- fp16 saves 10–20%. About 10 ms of each run is fixed cost (upload, dispatch, read back), whatever the network's size.
- More room, if needed: the outline every 3rd frame instead of every 2nd frees about 9 ms a frame. That would allow plain width 32 (4.9M, 37 ms) at about 13 frames a second.
- **WebAssembly is far too slow**: even the smallest variant takes 40 ms on top of a mirror that is already slower there. The realistic mode is **WebGPU only**; other devices keep the overlay.
- **Resolution is the honest limit**: the person crop is 192×256, upscaled for display. It will look softer than paid services.
- Not yet measured: phones (needs an HTTPS page on the phone), and CatVTON's speed on Kaggle's free GPUs (needs a Kaggle account).

## Step 2: the training data

Everything goes to `~/.cache/clothseeker/live-render/data` (or `LIVE_RENDER_DATA`), never the repo. Every step resumes where it stopped.

| Step | Script | What it makes | Time |
|---|---|---|---|
| People | `data/people.ts <count> [max-new]` | AI-generated people (FLUX.2 klein on Cloudflare's free allowance), 768×1024, as a webcam sees them: facing it, in their own everyday clothes, at home, in varied light and framings (head to feet, to the knees, to the hips, to the chest). **Nobody real.** Their prompts are kept in `people.json`. | ~8 s each |
| Pairs | `pairsFor` in `data/store.ts` | Each person tries 5 garments made for them (dresses for women; shirts and panjabis for men), spread evenly over the catalogue | |
| Inputs | `data/inputs.ts [limit]` | The live mirror's frame for each pair, drawn by **the shop's own mirror code** in Chrome (`data/mirror-page.ts`, bundled with esbuild; `lib/vision/mirror/frame.ts`), plus where the garment was drawn (`.cover.png`). A still photo is shown for 8 frames, so smoothing and fitting settle. | ~3 s each |
| Targets | `data/targets.ts [limit]` | The teacher's photo for each pair: the shop's own local try-on (`LocalTryOn`: CatVTON with the worker's body mask and crop), the garment cut out as the worker does | ~51 s each |
| Progress | `data/progress.ts [count]` | How many people, pairs, inputs and targets are done | |

**Unattended:** `caffeinate -i zsh ml/live-render/data/collect.sh [people=400] [per-day=120]`. Once a day it adds up to `per-day` people, then renders inputs and teacher photos in chunks until every pair is done. The Cloudflare allowance is **shared with the shop's own AI features** (motifs, sketches), so keep the daily share small. The teacher takes most of the 8 GB Mac's memory: don't run the local worker's try-on or the local planner at the same time.

400 people make 2,000 pairs: about 28 hours of the teacher, plus 4 days for the people at 120 a day.

**Checked on the pilot** (6 people, 30 pairs, 2026-11-28): every input was placed (no "no body"), and the teacher's photos line up with the inputs (same person, pose and room). The mirror's shirt sits bulky and flat; the teacher's follows the body, with folds and the room's light. That difference is what LiveRender learns.

**Licence:** the teacher (CatVTON) weights are non-commercial, so the trained LiveRender is too: fine for this academic prototype, not for a commercial launch.

## Step 3: training

| Script | What it does |
|---|---|
| `prepare.py [data-dir]` | Crops every finished pair around the garment: the mirror's coverage grown a fifth of its width for each arm, in the model's 3:4 shape, stored at 1.5× (288×384) so training can vary scale and position. `crops/<pair>.npz`, about 220 KB a pair (2,000 pairs ≈ 440 MB). The live mirror will crop the same way from its own coverage (`crop_box`). |
| `train.py --data … --out …` | Trains on NVIDIA (CUDA), Apple (MPS) or the CPU. Holds out every tenth person (by a hash of the id), so the numbers are on people it never saw; `l1_mirror` is how far today's mirror is from the teacher, the number to beat. Saves the best weights, held-out samples (mirror \| LiveRender \| teacher) and a log, and with `--export` the browser's model (`live-render.onnx`, float32: float16 needs the GPU's optional shader-f16 feature, which many devices lack). |
| `kaggle_train.py [--steps] [--perceptual] [--in-place] [--dry-run]` | Uploads the crops as a **private** Kaggle dataset, runs `train.py` as a private script on a free T4 GPU, waits and downloads the results to `~/.cache/clothseeker/live-render/runs/<time>/`. Needs a Kaggle API token in `~/.kaggle/access_token` (kaggle.com → Settings → API → Generate New Token; `chmod 600`, never in the repo) or a legacy `~/.kaggle/kaggle.json`. It trains the warp model unless `--in-place`. `--dry-run` runs the same joined script here for 20 steps first. Kaggle gives GPUs and internet only to **phone-verified** accounts (the script stops at once without a GPU); a free account runs at most 2 GPU sessions at a time, and the queue for a T4 can take hours. |

**How it learns:**

- **Augmentation:** scale and position ±12% / ±5%, mirroring, the room's light (gain, tint, gamma; the same for the frame and the teacher), and webcam noise on the frame only.
- **The previous frame (self-anchoring):** in 35% of examples it is the mirror's own frame (a first frame). Otherwise it is the teacher's photo moved by up to 3%, scaled ±3%, softened and slightly recoloured, so the model learns to use its last answer without copying it blindly.
- **Losses:** L1 on the composited picture, L1 on its edges (×0.5), and optionally a perceptual loss (VGG16's early layers, `--perceptual`, 0.1 by default on Kaggle), which rewards real texture over blur.
- **Warp (`--warp`, the default on Kaggle):** the model moves the frame's own pixels (a flow, GridSample) and shades them, plus a small colour correction, instead of repainting; a smoothness loss on the flow (`--smooth`, 0.05) keeps the garment from tearing. Apple's GPU has no GridSample backward pass, so local runs set `PYTORCH_ENABLE_MPS_FALLBACK=1` (that step on the CPU); CUDA needs nothing. In Chrome on WebGPU the warp costs about 1 ms a frame (26.5 against 25.6 ms, measured with the collector running).
- **Sharpness** (reported with every held-out check): the output's fine detail inside the garment against the teacher's, 1 = as sharp. L1 alone rewards a blurred average, so a model must beat `l1_mirror` **and** stay near 1 here.
- AdamW, learning rate 2e-3 with warm-up and cosine decay, gradient clipping.

**Checked 2026-11-28 on the 3 pairs then finished:** on the M1 GPU the network learns them (L1 0.063 → 0.034 in 600 steps, about a minute: memorising, not yet generalising). The perceptual loss and the export work. The joined Kaggle script runs in a dry run. The exported model runs in 17.4 ms on WebGPU in Chrome, as the speed test predicted.

**First real run (Kaggle T4, 2026-11-30, 302 pairs: 257 trained, 45 held out, 20,000 steps, in-place model):** held-out L1 0.066 against the mirror's 0.092, plateauing after about 10,000 steps. But the garment came out blurred: buttons, collars and embroidery smeared (sharpness **0.38**; the mirror's overlay 1.19). The in-place model can only recolour where it stands, so detail the teacher puts elsewhere gets averaged away. Not shipped; this led to the warp model.

**Training on this Mac instead of Kaggle:** `zsh ml/live-render/train_local.sh [min-pairs=600] [steps=6000]` waits until enough teacher photos exist, then prepares and trains on the Mac's GPU. Don't run it alongside the data collector: on 2026-11-30 the two together ran the 8 GB Mac's GPU out of memory, the teacher's try-ons timed out and the training crashed (a Metal internal error).

## Step 4: in the shop

The live mirror's **Realistic (beta)** mode runs LiveRender on every frame (see [docs/developers/live-try-on.md](../../docs/developers/live-try-on.md#realistic-liverender-beta)). It is built and checked end to end, but stays hidden until a trained model is shipped:

1. Train (step 3) and look at the held-out samples: LiveRender must beat `l1_mirror` clearly **and** look better.
2. Copy the run's `live-render.onnx` to `ml/live-render/model/live-render.onnx` (our own model is kept in the repo, about 5 MB).
3. Set `LIVE_RENDER_MODEL` in `lib/vision/runtime/assets.ts`: `id: "render"`, `file` that path, `local: true`, its `sha256` and `bytes`, licence `CC BY-NC-SA 4.0 (distilled from CatVTON)`. `pnpm vision:fetch` copies it into `public/vision/models` and checks it.
4. Run `tests/e2e/live-mirror.spec.ts` (its Realistic test runs once a model is set).

**Checked 2026-11-29** with an untrained export: the button appears on WebGPU, the model runs in the vision worker on every frame, its answer lands on the garment, and no errors occur. Doing so found that WebGPU had never started in the shop (wrong runtime files, now fixed). float16 exports fail where the GPU lacks shader-f16, so exports are float32.
