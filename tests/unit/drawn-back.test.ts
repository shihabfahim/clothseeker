import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { frameGarmentPhoto, PHOTO_HEIGHT, PHOTO_WIDTH } from "@/lib/garment-photo/align";
import { backMatches, drawnBackPicture, fitParts } from "@/lib/garment-photo/drawn-back";

// The back drawn by an image model: kept only when it is the same garment as the front, fitted onto the
// front's box and parts. Synthetic garments: two colour bands on a plain backdrop.

const PINK = { r: 226, g: 74, b: 140 };
const BLUE = { r: 150, g: 200, b: 232 };
const GREY = { r: 241, g: 240, b: 237 };

/** A garment of two bands (pink over blue) at `box` on a grey photo, with an optional white "mannequin head" above it. */
async function garmentPhoto(width: number, height: number, box: { left: number; top: number; width: number; height: number }, options: { head?: boolean; bottom?: typeof BLUE } = {}): Promise<Buffer> {
  const half = Math.round(box.height / 2);
  const band = (h: number, background: typeof PINK) => sharp({ create: { width: box.width, height: h, channels: 3, background } }).png().toBuffer();
  const layers = [
    { input: await band(half, PINK), left: box.left, top: box.top },
    { input: await band(box.height - half, options.bottom ?? BLUE), left: box.left, top: box.top + half },
  ];
  if (options.head) {
    const headW = Math.round(box.width * 0.3);
    const headH = Math.round(box.height * 0.45);
    layers.push({ input: await sharp({ create: { width: headW, height: headH, channels: 3, background: { r: 250, g: 250, b: 250 } } }).png().toBuffer(), left: box.left + Math.round((box.width - headW) / 2), top: box.top - headH });
  }
  return sharp({ create: { width, height, channels: 3, background: GREY } }).composite(layers).jpeg({ quality: 95 }).toBuffer();
}

/** A matte that marks exactly the non-grey pixels, as a good segmentation model would. */
async function matteOf(photo: Buffer) {
  const { data, info } = await sharp(photo).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = new Uint8Array(info.width * info.height);
  for (let p = 0; p < alpha.length; p += 1) {
    const d = Math.abs((data[p * 3] ?? 0) - GREY.r) + Math.abs((data[p * 3 + 1] ?? 0) - GREY.g) + Math.abs((data[p * 3 + 2] ?? 0) - GREY.b);
    alpha[p] = d > 30 ? 255 : 0;
  }
  return { width: info.width, height: info.height, alpha };
}

async function front() {
  const photo = await garmentPhoto(600, 800, { left: 150, top: 200, width: 300, height: 360 });
  const framed = await frameGarmentPhoto(photo, "shoulders", undefined, undefined, await matteOf(photo));
  const body = await sharp(framed.alpha).png().toBuffer();
  return { framed, parts: [{ id: "body", png: body }] };
}

describe("a drawn back", () => {
  it("is kept when it's the same garment, drawn at another size and place, and fitted onto the front's box", async () => {
    const { framed, parts } = await front();
    const drawn = await garmentPhoto(768, 1024, { left: 200, top: 300, width: 380, height: 450 });
    const result = await drawnBackPicture({ image: drawn, matte: await matteOf(drawn) }, "shoulders", { image: framed.image, alpha: framed.alpha }, parts);
    expect(result.check?.ok).toBe(true);
    expect(result.check?.overlap).toBeGreaterThan(0.9);
    const picture = result.picture;
    if (!picture) throw new Error("expected a picture");
    expect(await sharp(picture.image).metadata().then((m) => [m.format, m.width, m.height])).toEqual(["webp", PHOTO_WIDTH, PHOTO_HEIGHT]);
    expect(picture.masks.map((m) => m.id)).toEqual(["body"]);
  });

  it("is refused with a mannequin's head on it, or in other colours", async () => {
    const { framed, parts } = await front();
    const withHead = await garmentPhoto(768, 1024, { left: 200, top: 420, width: 380, height: 450 }, { head: true });
    const headed = await drawnBackPicture({ image: withHead, matte: await matteOf(withHead) }, "shoulders", { image: framed.image, alpha: framed.alpha }, parts);
    expect(headed.picture).toBeNull();
    expect(headed.check?.aspectChange).toBeGreaterThan(0.2);

    const green = await garmentPhoto(768, 1024, { left: 200, top: 300, width: 380, height: 450 }, { bottom: { r: 60, g: 160, b: 80 } });
    const recoloured = await drawnBackPicture({ image: green, matte: await matteOf(green) }, "shoulders", { image: framed.image, alpha: framed.alpha }, parts);
    expect(recoloured.picture).toBeNull();
    expect(recoloured.check?.sameColours).toBeLessThan(0.85);
  });

  it("checks outline and colours", () => {
    const n = 100;
    const rgb = new Uint8Array(n * 3).fill(120);
    const alpha = Uint8Array.from({ length: n }, (_, p) => (p < 50 ? 255 : 0));
    expect(backMatches({ rgb, alpha }, { rgb, alpha }, 0)).toMatchObject({ overlap: 1, sameColours: 1, ok: true });
    const shifted = Uint8Array.from({ length: n }, (_, p) => (p >= 30 && p < 80 ? 255 : 0));
    expect(backMatches({ rgb, alpha }, { rgb, alpha: shifted }, 0).ok).toBe(false);
  });

  it("gives every pixel of the drawn outline to the nearest of the front's parts", () => {
    // 4×1: part 0 covers x=0, part 1 covers x=3; the drawn outline covers all four.
    const parts = [Uint8Array.from([255, 0, 0, 0]), Uint8Array.from([0, 0, 0, 255])];
    const [left, right] = fitParts(Uint8Array.from([255, 255, 255, 255]), parts, 4, 1);
    expect(Array.from(left ?? [])).toEqual([255, 255, 0, 0]);
    expect(Array.from(right ?? [])).toEqual([0, 0, 255, 255]);
  });
});
