import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { cutoutInput, matteFromScores } from "@/lib/ai/providers/cutout-local";
import { analysePhoto } from "@/lib/garment-photo/align";
import { garmentFromMatte, maskArea, SegmentationError, type Mask, type Matte } from "@/lib/garment-photo/segment";

// The garment cut-out model's edges (pure parts; the model itself only runs in the worker) and how the
// garment pipeline uses its matte.

const W = 300;
const H = 400;
const BACKDROP = { r: 91, g: 155, b: 213 };
// A garment like the customer's hoodie: pink on top, light blue at the bottom, on a blue backdrop.
const GARMENT = { left: 60, top: 60, right: 240, bottom: 340 };

async function hoodiePhoto(): Promise<Buffer> {
  const half = Math.round((GARMENT.bottom - GARMENT.top) / 2);
  const width = GARMENT.right - GARMENT.left;
  const pink = await sharp({ create: { width, height: half, channels: 3, background: { r: 228, g: 72, b: 135 } } }).png().toBuffer();
  const lightBlue = await sharp({ create: { width, height: GARMENT.bottom - GARMENT.top - half, channels: 3, background: { r: 158, g: 205, b: 232 } } }).png().toBuffer();
  return sharp({ create: { width: W, height: H, channels: 3, background: BACKDROP } })
    .composite([
      { input: pink, left: GARMENT.left, top: GARMENT.top },
      { input: lightBlue, left: GARMENT.left, top: GARMENT.top + half },
    ])
    .jpeg({ quality: 95 })
    .toBuffer();
}

/** What a good model answers: the garment's rectangle, plus a thin hanger hook above it. */
function modelMatte(): Matte {
  const alpha = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const garment = x >= GARMENT.left && x < GARMENT.right && y >= GARMENT.top && y < GARMENT.bottom;
      const hook = x >= 146 && x < 154 && y >= 20 && y < GARMENT.top;
      alpha[y * W + x] = garment || hook ? 250 : 3;
    }
  }
  return { width: W, height: H, alpha };
}

function rowsOf(mask: Mask): { first: number; last: number } {
  let first = -1;
  let last = -1;
  for (let y = 0; y < mask.height; y += 1) {
    if (mask.data.subarray(y * mask.width, (y + 1) * mask.width).some((v) => v === 1)) {
      if (first < 0) first = y;
      last = y;
    }
  }
  return { first, last };
}

describe("garment cut-out model", () => {
  it("feeds the model planar pixels, 0–1 less 0.5, and reads its answer as 0–255", () => {
    const rgb = Uint8Array.from([255, 0, 51, 0, 255, 102]);
    const input = cutoutInput(rgb, 1);
    expect(Array.from(input).map((v) => Number(v.toFixed(2)))).toEqual([0.5, -0.5, -0.3]);
    const two = cutoutInput(Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]), 2);
    // Red plane first, then green, then blue.
    expect(Array.from(two.subarray(0, 4))).toEqual([0.5, -0.5, -0.5, 0.5]);
    expect(Array.from(two.subarray(4, 8))).toEqual([-0.5, 0.5, -0.5, 0.5]);
    expect(matteFromScores(Float32Array.from([-0.2, 0, 0.5, 1.3]), 2)).toEqual({ width: 2, height: 2, alpha: Uint8Array.from([0, 0, 128, 255]) });
  });

  it("keeps the biggest piece and drops a hanger hook, like the colour rule", () => {
    const matte = modelMatte();
    const mask: Mask = { width: W, height: H, data: Uint8Array.from(matte.alpha, (v) => (v >= 128 ? 1 : 0)) };
    const garment = garmentFromMatte(mask);
    expect(rowsOf(garment)).toEqual({ first: GARMENT.top, last: GARMENT.bottom - 1 });
    expect(() => garmentFromMatte({ width: W, height: H, data: new Uint8Array(W * H) })).toThrow(SegmentationError);
  });

  it("keeps a garment band close to the backdrop's colour, which the colour rule loses", async () => {
    const photo = await hoodiePhoto();
    const byModel = (await analysePhoto(photo, W, "several", undefined, modelMatte())).parts.garment;
    const rows = rowsOf(byModel);
    expect(rows.first).toBeLessThanOrEqual(GARMENT.top + 2);
    expect(rows.last).toBeGreaterThanOrEqual(GARMENT.bottom - 3);
    expect(maskArea(byModel)).toBeGreaterThan((GARMENT.right - GARMENT.left) * (GARMENT.bottom - GARMENT.top) * 0.95);

    // The colour rule on the same photo misses most of the light blue half (why the model is used).
    let byColour: Mask | null = null;
    try {
      byColour = (await analysePhoto(photo, W, "several")).parts.garment;
    } catch (error) {
      if (!(error instanceof SegmentationError)) throw error;
    }
    expect(byColour ? maskArea(byColour) : 0).toBeLessThan(maskArea(byModel) * 0.8);
  });
});
