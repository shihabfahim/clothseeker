import { MATERIALS, type MaterialId } from "@/lib/catalog/materials";

import { luminance, shadeRange } from "./shade";

// How a fabric changes the look of the garment in the preview, on top of its colour: silk and satin
// shine (their highlights brighten and their folds deepen), wool is matte, linen and khadi show a slubby
// weave, wool a twill, georgette and chiffon a fine crepe grain. Drawn over the whole garment (every
// region's mask), after recolouring and before printed items. Pure and shared by the server renderer
// and the browser preview: the same inputs paint the same pixels.

/** Whether a fabric changes the picture at all (cotton, the plain photo, doesn't). */
export function hasMaterialLook(id: MaterialId): boolean {
  const m = MATERIALS[id];
  return m.sheen !== 0 || m.texture !== "none";
}

/** A deterministic pseudo-random value in [0, 1) for integer coordinates. */
function hash(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothstep(from: number, to: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** Brightness factor of the weave at a pixel (1 = unchanged). `pxPerCm` keeps threads their real size. */
function weave(texture: (typeof MATERIALS)[MaterialId]["texture"], x: number, y: number, pxPerCm: number): number {
  switch (texture) {
    case "none":
      return 1;
    case "slub":
    case "coarse": {
      // Weft threads of slightly uneven thickness, with the odd thick slub along a thread.
      const coarse = texture === "coarse";
      const thread = Math.max(2, pxPerCm * (coarse ? 0.4 : 0.25));
      const row = Math.floor(y / thread);
      const column = Math.floor(x / thread);
      const slubLength = thread * (coarse ? 5 : 8);
      const slub = hash(row, Math.floor(x / slubLength) + 7919) > (coarse ? 0.8 : 0.86) ? 0.05 : 0;
      const amount = coarse ? 0.09 : 0.06;
      return 1 + amount * (hash(row, 1) - 0.5) + amount * 0.6 * (hash(column, 2) - 0.5) + slub;
    }
    case "twill": {
      // Diagonal ribs.
      const period = Math.max(3, pxPerCm * 0.3);
      const phase = ((x + y) / period) % 1;
      return 1 + 0.05 * (Math.abs(phase - 0.5) * 4 - 1);
    }
    case "crepe": {
      // A fine, even grain.
      const cell = Math.max(1, Math.round(pxPerCm * 0.08));
      return 1 + 0.05 * (hash(Math.floor(x / cell), Math.floor(y / cell)) - 0.5);
    }
  }
}

/**
 * Applies fabric `id`'s look in place. `pixels` has `channels` values per pixel (3 or 4, alpha left
 * alone); `mask` one value per pixel at `maskStride` (the union of the garment's region masks: 255 on
 * the fabric). `pxPerCm`: pixels per centimetre of fabric at this picture size.
 */
export function applyMaterialLook(
  pixels: { [index: number]: number; length: number },
  channels: number,
  mask: ArrayLike<number>,
  maskStride: number,
  width: number,
  height: number,
  id: MaterialId,
  pxPerCm: number,
): void {
  const material = MATERIALS[id];
  if (!hasMaterialLook(id)) return;
  const range = shadeRange(pixels as ArrayLike<number>, channels, mask, maskStride);
  const spread = Math.max(0.02, range.high - range.low);
  const sheen = material.sheen;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      const m = (mask[p * maskStride] ?? 0) / 255;
      if (m <= 0) continue;
      const i = p * channels;
      const r = pixels[i] ?? 0;
      const g = pixels[i + 1] ?? 0;
      const b = pixels[i + 2] ?? 0;
      const t = Math.min(1, Math.max(0, (luminance(r, g, b) - range.low) / spread));
      let scale = weave(material.texture, x, y, pxPerCm);
      let towardsWhite = 0;
      if (sheen > 0) {
        // Shine: highlights brighten towards white, folds deepen.
        towardsWhite = sheen * 0.5 * smoothstep(0.55, 1, t) ** 1.5;
        scale *= 1 - sheen * 0.2 * (1 - smoothstep(0, 0.45, t));
      } else if (sheen < 0) {
        // Matte: highlights soften.
        scale *= 1 + sheen * 0.35 * smoothstep(0.6, 1, t);
      }
      for (let k = 0; k < 3; k += 1) {
        const v = pixels[i + k] ?? 0;
        const looked = v * scale + (255 - v * scale) * towardsWhite;
        pixels[i + k] = Math.max(0, Math.min(255, Math.round(v + (looked - v) * m)));
      }
    }
  }
}
