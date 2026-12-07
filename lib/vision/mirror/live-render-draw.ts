import { coverageBounds, liveRenderOutput, previousPlacement, RENDER_H, RENDER_W, renderBox, type Box } from "./live-render";

// LiveRender in the live mirror, the browser part: after MirrorFrame has drawn the garment, the crop
// around it goes to LiveRender (in the vision worker), and its answer is laid back over the frame where
// its blend mask says. Its previous answer, lined up with this frame's crop, goes in too, so the
// garment stays steady from frame to frame. See live-render.ts for the pure part.

/** The coverage is measured on a copy this wide (cheap, and plenty for a crop box). */
const BOUNDS_WIDTH = 160;

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("2D canvas unavailable");
  return [canvas, context];
}

export type RenderRunner = (frame: ImageBitmap, cover: ImageBitmap, previous: ImageBitmap) => Promise<Float32Array>;

export class LiveRenderer {
  private readonly small = canvasOf(BOUNDS_WIDTH, BOUNDS_WIDTH);
  private readonly frame = canvasOf(RENDER_W, RENDER_H);
  private readonly cover = canvasOf(RENDER_W, RENDER_H);
  private readonly previous = canvasOf(RENDER_W, RENDER_H);
  private readonly answer = canvasOf(RENDER_W, RENDER_H);
  /** The last result (frame with the answer laid on it), and the crop it was made for. */
  private readonly last = canvasOf(RENDER_W, RENDER_H);
  private lastBox: Box | null = null;

  constructor(private readonly run: RenderRunner) {}

  /** Forgets the previous answer (the person left, or Realistic was switched off). */
  reset(): void {
    this.lastBox = null;
  }

  /**
   * Repaints the garment in `context` (the mirror's frame, as MirrorFrame drew it; `coverage` is where
   * it drew the garment). Returns false when there was no garment to repaint.
   */
  async apply(context: CanvasRenderingContext2D, coverage: HTMLCanvasElement): Promise<boolean> {
    const [smallCanvas, small] = this.small;
    const scale = coverage.width / BOUNDS_WIDTH;
    const smallHeight = Math.max(1, Math.round(coverage.height / scale));
    if (smallCanvas.height !== smallHeight) smallCanvas.height = smallHeight;
    small.clearRect(0, 0, BOUNDS_WIDTH, smallHeight);
    small.drawImage(coverage, 0, 0, BOUNDS_WIDTH, smallHeight);
    const bounds = coverageBounds(small.getImageData(0, 0, BOUNDS_WIDTH, smallHeight).data, BOUNDS_WIDTH, smallHeight, scale);
    if (!bounds) {
      this.reset();
      return false;
    }
    const box = renderBox(bounds);
    const crop = ([, target]: [HTMLCanvasElement, CanvasRenderingContext2D], source: CanvasImageSource) => {
      target.clearRect(0, 0, RENDER_W, RENDER_H);
      target.drawImage(source, box.x, box.y, box.width, box.height, 0, 0, RENDER_W, RENDER_H);
    };
    crop(this.frame, context.canvas);
    crop(this.cover, coverage);
    // The previous answer where it lies in this crop; the frame itself where it doesn't (or on the first frame).
    const [, previous] = this.previous;
    previous.clearRect(0, 0, RENDER_W, RENDER_H);
    previous.drawImage(this.frame[0], 0, 0);
    const placed = this.lastBox ? previousPlacement(this.lastBox, box) : null;
    if (placed) previous.drawImage(this.last[0], placed.x, placed.y, placed.width, placed.height);

    const [frame, cover, before] = await Promise.all([createImageBitmap(this.frame[0]), createImageBitmap(this.cover[0]), createImageBitmap(this.previous[0])]);
    const output = await this.run(frame, cover, before);
    const [answerCanvas, answer] = this.answer;
    answer.putImageData(new ImageData(liveRenderOutput(output), RENDER_W, RENDER_H), 0, 0);
    const [, last] = this.last;
    last.clearRect(0, 0, RENDER_W, RENDER_H);
    last.drawImage(this.frame[0], 0, 0);
    last.drawImage(answerCanvas, 0, 0);
    this.lastBox = box;
    // Laid back on the frame, enlarged to the crop's size; the blend mask (its alpha) keeps the rest.
    context.save();
    context.imageSmoothingQuality = "high";
    context.drawImage(answerCanvas, box.x, box.y, box.width, box.height);
    context.restore();
    return true;
  }
}
