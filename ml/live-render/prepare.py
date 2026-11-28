"""Step 3a: crops every finished pair of the training data (data/*.ts) around the garment, small enough
to train on quickly and to upload to Kaggle.

For each pair with an input (the live mirror's frame) and a target (the teacher's photo), the crop box
is where the mirror drew the garment, grown for arms and the teacher's slightly different outline, in
LiveRender's 3:4 shape, plus a margin the trainer uses to vary scale and position. Saved as
crops/<pair>.npz: frame, cover, target (uint8, CROP_H x CROP_W). The live mirror will crop the same
way from its own coverage (`crop_box`), so training and use agree.

  python ml/live-render/prepare.py [data-dir]
"""

import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# LiveRender's own size (model.py, the speed test's choice) and the stored crop: 1.5x, for augmentation.
MODEL_W, MODEL_H = 192, 256
CROP_W, CROP_H = 288, 384
# Around the garment's coverage: a fifth of its width for each arm, a twelfth of its height above and below.
GROW_X = 0.2
GROW_Y = 1 / 12
# The stored crop's margin around the model's box (CROP / MODEL).
MARGIN = CROP_W / MODEL_W


def crop_box(cover: np.ndarray, margin: float = 1.0) -> tuple[float, float, float, float] | None:
    """The model's 3:4 box (x, y, w, h, frame pixels) around where the garment covers, times `margin`."""
    ys, xs = np.nonzero(cover > 127)
    if len(xs) == 0:
        return None
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    w, h = (x1 - x0) * (1 + 2 * GROW_X), (y1 - y0) * (1 + 2 * GROW_Y)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    # The model's shape: grow the shorter side.
    if w / h > MODEL_W / MODEL_H:
        h = w * MODEL_H / MODEL_W
    else:
        w = h * MODEL_W / MODEL_H
    w, h = w * margin, h * margin
    return cx - w / 2, cy - h / 2, w, h


def cut(image: Image.Image, box: tuple[float, float, float, float], size: tuple[int, int]) -> np.ndarray:
    """`box` of the image resized to `size`; outside the frame repeats its edge (as the camera would continue)."""
    x, y, w, h = box
    pad = int(max(w, h))
    arr = np.asarray(image)
    padded = np.pad(arr, ((pad, pad), (pad, pad)) + ((0, 0),) * (arr.ndim - 2), mode="edge")
    region = Image.fromarray(padded).crop((round(x + pad), round(y + pad), round(x + w + pad), round(y + h + pad)))
    return np.asarray(region.resize(size, Image.Resampling.LANCZOS))


def main() -> None:
    data = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("LIVE_RENDER_DATA", Path.home() / ".cache/clothseeker/live-render/data"))
    out = data / "crops"
    out.mkdir(exist_ok=True)
    made = skipped = 0
    for target in sorted((data / "targets").glob("*.png")):
        pair = target.stem
        dest = out / f"{pair}.npz"
        if dest.exists():
            continue
        frame_file, cover_file = data / "inputs" / f"{pair}.png", data / "inputs" / f"{pair}.cover.png"
        if not frame_file.exists() or not cover_file.exists():
            continue
        cover = Image.open(cover_file).convert("L")
        box = crop_box(np.asarray(cover), MARGIN)
        if box is None:
            skipped += 1
            continue
        size = (CROP_W, CROP_H)
        np.savez_compressed(
            dest,
            frame=cut(Image.open(frame_file).convert("RGB"), box, size),
            cover=cut(cover, box, size),
            target=cut(Image.open(target).convert("RGB"), box, size),
        )
        made += 1
    total = len(list(out.glob("*.npz")))
    print(json.dumps({"msg": "prepare.done", "made": made, "skipped": skipped, "crops": total}))


if __name__ == "__main__":
    main()
