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

Built from MobileNet-style depthwise-separable blocks, so it is cheap enough to run on every frame.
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


class LiveRender(nn.Module):
    """A small U-Net: `width` channels at full resolution, doubling at each of the 4 downsamplings.
    `block`: "separable" (depthwise + pointwise) or "plain" (ordinary 3x3 convolutions)."""

    def __init__(self, width: int = 16, blocks: int = 2, block: str = "separable"):
        super().__init__()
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
        self.head = nn.Conv2d(widths[0], OUT_CHANNELS, 3, 1, 1)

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
