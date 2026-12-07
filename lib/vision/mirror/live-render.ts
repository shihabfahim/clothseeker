// LiveRender in the live mirror, the pure part: where it looks, what it's given and what comes back.
// LiveRender (ml/live-render) repaints the garment area of the mirror's frame so the garment looks worn.
// It reads a 192×256 crop around the garment: the mirror's frame, where the garment was drawn, and its
// own previous answer (so frames stay consistent). It answers a picture and a blend mask. The crop is
// worked out exactly as its training data was (ml/live-render/prepare.py, `crop_box`): keep them equal.

export const RENDER_W = 192;
export const RENDER_H = 256;
/** Around the garment's coverage: a fifth of its width for each arm, a twelfth of its height above and below. */
const GROW_X = 0.2;
const GROW_Y = 1 / 12;

export type Box = { x: number; y: number; width: number; height: number };
export type Bounds = { left: number; top: number; right: number; bottom: number };

/** The model's 3:4 box (frame pixels) around where the garment covers. */
export function renderBox(bounds: Bounds): Box {
  let width = (bounds.right - bounds.left) * (1 + 2 * GROW_X);
  let height = (bounds.bottom - bounds.top) * (1 + 2 * GROW_Y);
  if (width / height > RENDER_W / RENDER_H) height = (width * RENDER_H) / RENDER_W;
  else width = (height * RENDER_W) / RENDER_H;
  const cx = (bounds.left + bounds.right) / 2;
  const cy = (bounds.top + bounds.bottom) / 2;
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

/**
 * Where the alpha of an RGBA picture is over half (the garment's coverage), scaled by `scale` back to
 * frame pixels; null when it covers nothing.
 */
export function coverageBounds(rgba: ArrayLike<number>, width: number, height: number, scale: number): Bounds | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((rgba[(y * width + x) * 4 + 3] ?? 0) <= 127) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  }
  return right > left ? { left: left * scale, top: top * scale, right: right * scale, bottom: bottom * scale } : null;
}

/**
 * The model's input, [1, 7, 256, 192] planar, 0–1: the frame's RGB, the garment's coverage (the cover
 * picture's alpha), the previous answer's RGB. All three are RENDER_W × RENDER_H RGBA pictures.
 */
export function liveRenderInput(frame: ArrayLike<number>, cover: ArrayLike<number>, previous: ArrayLike<number>): Float32Array {
  const plane = RENDER_W * RENDER_H;
  const out = new Float32Array(plane * 7);
  for (let p = 0; p < plane; p += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[c * plane + p] = (frame[p * 4 + c] ?? 0) / 255;
      out[(4 + c) * plane + p] = (previous[p * 4 + c] ?? 0) / 255;
    }
    out[3 * plane + p] = (cover[p * 4 + 3] ?? 0) / 255;
  }
  return out;
}

/** The model's answer, [1, 4, 256, 192] planar (RGB and blend mask, 0–1) → an RGBA picture to lay over the frame. */
export function liveRenderOutput(output: ArrayLike<number>): Uint8ClampedArray<ArrayBuffer> {
  const plane = RENDER_W * RENDER_H;
  const rgba = new Uint8ClampedArray(plane * 4);
  for (let p = 0; p < plane; p += 1) {
    for (let c = 0; c < 4; c += 1) rgba[p * 4 + c] = Math.round((output[c * plane + p] ?? 0) * 255);
  }
  return rgba;
}

/**
 * Where box `from` lies in box `to`'s crop (crop pixels): the previous answer is drawn there, so it
 * lines up with this frame when the crop has moved. Null when they don't overlap enough to help
 * (the person moved a lot, or the crop jumped): then the model starts from the frame alone.
 */
export function previousPlacement(from: Box, to: Box): Box | null {
  const sx = RENDER_W / to.width;
  const sy = RENDER_H / to.height;
  const placed = { x: (from.x - to.x) * sx, y: (from.y - to.y) * sy, width: from.width * sx, height: from.height * sy };
  const overlapW = Math.max(0, Math.min(placed.x + placed.width, RENDER_W) - Math.max(placed.x, 0));
  const overlapH = Math.max(0, Math.min(placed.y + placed.height, RENDER_H) - Math.max(placed.y, 0));
  const scaleChange = Math.abs(Math.log(from.width / to.width));
  return (overlapW * overlapH) / (RENDER_W * RENDER_H) >= 0.8 && scaleChange < 0.15 ? placed : null;
}
