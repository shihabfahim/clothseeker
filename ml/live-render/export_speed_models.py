"""Step 1 (speed test): exports untrained LiveRender variants to ONNX, to time them in the browser.

Random weights cost the same to run as trained ones, so this answers "is it fast enough?" before any
training. Writes to the folder given (never into the repo: model files are large and generated).

  python ml/live-render/export_speed_models.py <out-dir>
"""

import json
import sys
from pathlib import Path

import torch

from model import IN_CHANNELS, HalfPrecision, LiveRender, parameter_count

# Width of the network × the crop it works on (portrait, width × height, multiples of 16) × its blocks
# × float32 or float16.
WIDTHS = [16, 32, 48]
SIZES = [(192, 256), (256, 352)]
BLOCKS = ["separable", "plain"]
PRECISIONS = ["fp32", "fp16"]


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(0)
    listing = []
    for block in BLOCKS:
        for width in WIDTHS:
            for precision in PRECISIONS:
                base = LiveRender(width=width, block=block).eval()
                params = parameter_count(base)
                model = HalfPrecision(base).eval() if precision == "fp16" else base
                for w, h in SIZES:
                    name = f"live-render-{block}-w{width}-{precision}-{w}x{h}.onnx"
                    dummy = torch.rand(1, IN_CHANNELS, h, w)
                    torch.onnx.export(model, (dummy,), out / name, input_names=["input"], output_names=["output"], opset_version=17, dynamo=False)
                    size = (out / name).stat().st_size
                    listing.append({"file": name, "block": block, "width": width, "precision": precision, "w": w, "h": h, "params": params, "bytes": size})
                    print(json.dumps(listing[-1]))
    (out / "models.json").write_text(json.dumps(listing, indent=2))


if __name__ == "__main__":
    main()
