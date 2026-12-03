"""LiveRender: the small "student" network that makes the live mirror's garment look worn, on the device.

The live mirror (lib/vision/mirror) draws the garment's catalogue picture bent over the person: fast, but
it looks pasted on. LiveRender takes that frame and repaints the garment area so it looks worn (folds,
shading, natural edges), every frame, in the browser (ONNX Runtime Web, WebGPU). It will be trained by
distillation: the slow, realistic try-on model (CatVTON, ~50 s a photo) is the teacher.

Inputs, one tensor [1, 7, H, W], values 0-1, a portrait crop around the person:
  0-2  the mirror's frame (camera + garment overlay), RGB
  3    where the garment was drawn (its alpha)
  4-6  LiveRender's previous output for this crop (the overlay itself on the first frame), RGB:
       it keeps frames consistent, so the result doesn't flicker ("self-anchoring")
Output [1, 4, H, W]: RGB and a blend mask m. The picture shown is frame * (1 - m) + rgb * m, so outside
the garment (face, hands, room) the camera's own pixels stay exactly as they are.

Built from small convolution blocks, cheap enough to run on every frame. With `warp=True` it moves the
frame's own pixels (a flow) and shades them, instead of repainting: see `LiveRender`.
"""

import torch
from torch import nn
import torch.nn.functional as F

IN_CHANNELS = 7
OUT_CHANNELS = 4


class Separable(nn.Module):
    """Depthwise 3x3 then pointwise 1x1, with a residual when the shape allows."""

    def __init__(self, cin: int, cout: int, stride: int = 1):
        super().__init__()
        self.depthwise = nn.Conv2d(cin, cin, 3, stride, 1, groups=cin, bias=False)
        self.pointwise = nn.Conv2d(cin, cout, 1, bias=True)
        self.residual = stride == 1 and cin == cout

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        y = F.relu(self.pointwise(F.relu(self.depthwise(x))))
        return x + y if self.residual else y


class Plain(nn.Module):
    """An ordinary 3x3 convolution block (more arithmetic than Separable, but often faster on WebGPU)."""

    def __init__(self, cin: int, cout: int, stride: int = 1):
        super().__init__()
        self.conv = nn.Conv2d(cin, cout, 3, stride, 1, bias=True)
        self.residual = stride == 1 and cin == cout

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        y = F.relu(self.conv(x))
        return x + y if self.residual else y


WARP_RANGE = 0.25  # the furthest a pixel may be fetched from, in grid units (2 = the whole width): 1/8 of it
WARP_CHANNELS = 7  # flow (2), shading (1), colour correction (3), blend mask (1)


class LiveRender(nn.Module):
    """A small U-Net: `width` channels at full resolution, doubling at each of the 4 downsamplings.
    `block`: "separable" (depthwise + pointwise) or "plain" (ordinary 3x3 convolutions).

    `warp=True` (2026-12-01): instead of repainting the garment in place, the network says where each pixel
    should be fetched from in the mirror's frame (a flow, sampled with GridSample), then shades it and adds a
    small colour correction. Pixels are moved, not redrawn, so buttons, prints and embroidery stay sharp while
    the garment takes the teacher's shape (the first, in-place model blurred them: it could not move detail
    into line with the teacher's, so it averaged). Input and output are the same as without warp.
    `size` (width, height) is the crop the warp model runs on: its sampling grid is fixed to it."""

    def __init__(self, width: int = 16, blocks: int = 2, block: str = "separable", warp: bool = False, size: tuple[int, int] = (192, 256)):
        super().__init__()
        self.warp = warp
        self.last_flow: torch.Tensor | None = None  # the warp model's flow from the latest forward (for training's smoothness loss)
        Block = Plain if block == "plain" else Separable
        widths = [width, width * 2, width * 4, width * 8, width * 8]
        self.stem = nn.Conv2d(IN_CHANNELS, widths[0], 3, 1, 1)
        self.down = nn.ModuleList()
        for i in range(4):
            stage = [Block(widths[i], widths[i + 1], stride=2)] + [Block(widths[i + 1], widths[i + 1]) for _ in range(blocks - 1)]
            self.down.append(nn.Sequential(*stage))
        self.up = nn.ModuleList()
        for i in reversed(range(4)):
            stage = [Block(widths[i + 1] + widths[i], widths[i])] + [Block(widths[i], widths[i]) for _ in range(blocks - 1)]
            self.up.append(nn.Sequential(*stage))
        self.head = nn.Conv2d(widths[0], WARP_CHANNELS if warp else OUT_CHANNELS, 3, 1, 1)
        if warp:
            # Start as "no move, no shading, no correction", so training begins from the mirror's own frame.
            with torch.no_grad():
                self.head.weight[:6].zero_()
                self.head.bias[:6].zero_()
            w, h = size
            ys = (torch.arange(h, dtype=torch.float32) + 0.5) / h * 2 - 1
            xs = (torch.arange(w, dtype=torch.float32) + 0.5) / w * 2 - 1
            grid = torch.stack(torch.meshgrid(xs, ys, indexing="xy"), dim=-1).unsqueeze(0)  # [1, H, W, 2] as (x, y)
            self.register_buffer("grid", grid, persistent=False)
            # Fetches stay on the frame's edge pixel centres: "border" padding by clamping, because Apple's GPU
            # (MPS) has no border mode and plain zero padding works on every backend, the browser's included.
            self.register_buffer("limit", torch.tensor([1 - 1 / w, 1 - 1 / h]).view(1, 1, 1, 2), persistent=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        skips = []
        y = F.relu(self.stem(x))
        for stage in self.down:
            skips.append(y)
            y = stage(y)
        for stage in self.up:
            skip = skips.pop()
            y = F.interpolate(y, size=skip.shape[-2:], mode="bilinear", align_corners=False)
            y = stage(torch.cat([y, skip], dim=1))
        out = self.head(y)
        if self.warp:
            flow = torch.tanh(out[:, 0:2]) * WARP_RANGE
            self.last_flow = flow
            where = torch.minimum(torch.maximum(self.grid + flow.permute(0, 2, 3, 1), -self.limit), self.limit)
            fetched = F.grid_sample(x[:, 0:3], where, mode="bilinear", padding_mode="zeros", align_corners=False)
            shade = 1 + 0.5 * torch.tanh(out[:, 2:3])
            rgb = torch.clamp(fetched * shade + 0.25 * torch.tanh(out[:, 3:6]), 0.0, 1.0)
            return torch.cat([rgb, torch.sigmoid(out[:, 6:7])], dim=1)
        # RGB as a correction of the frame, and the blend mask: both 0-1.
        rgb = torch.clamp(x[:, 0:3] + torch.tanh(out[:, 0:3]), 0.0, 1.0)
        mask = torch.sigmoid(out[:, 3:4])
        return torch.cat([rgb, mask], dim=1)


class HalfPrecision(nn.Module):
    """Runs a model in float16 (half the memory traffic on the GPU) with float32 input and output."""

    def __init__(self, model: nn.Module):
        super().__init__()
        self.model = model.half()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.model(x.half()).float()


def parameter_count(model: nn.Module) -> int:
    return sum(p.numel() for p in model.parameters())
