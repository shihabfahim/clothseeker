import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { alignGarmentPhoto, alignPhoto, analysePhoto, BACKDROP, cutOutGarment, frameGarmentPhoto, PHOTO_HEIGHT, PHOTO_WIDTH, SHOULDER_Y, SHOULDERS, TORSO } from "@/lib/garment-photo/align";
import { findGarment, lengthRatio, maskArea, skirtRatio, sleeveReach, sleeveStyle } from "@/lib/garment-photo/segment";
import { ownPhotoPicture } from "@/lib/garment-photo/template";
import { luminance, shadeFactor, shadeRange } from "@/lib/design/shade";

// Synthetic catalogue photos: a dress (with soft vertical folds) on a cream mannequin and stand, on a
// grey studio gradient. Checks that the dress is found and split, and that styles are read back.

type Synthetic = { colour: string; sleeves: "sleeveless" | "short" | "long"; hem: number };

async function photo({ colour, sleeves, hem }: Synthetic): Promise<Buffer> {
  // 400×400 drawing; shoulders at y 90, waist at 170.
  const sleeve =
    sleeves === "short"
      ? `<path d="M160 92 L132 140 L152 150 L168 120 Z" fill="${colour}"/><path d="M240 92 L268 140 L248 150 L232 120 Z" fill="${colour}"/>`
      : sleeves === "long"
        ? `<path d="M160 92 L138 120 L128 250 L144 252 L158 140 Z" fill="${colour}"/><path d="M240 92 L262 120 L272 250 L256 252 L242 140 Z" fill="${colour}"/>`
        : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e4e4e2"/><stop offset="1" stop-color="#cfcfcd"/></linearGradient>
    <linearGradient id="fold" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity="0.25"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.15"/><stop offset="1" stop-color="#000" stop-opacity="0.25"/></linearGradient></defs>
    <rect width="400" height="400" fill="url(#bg)"/>
    <rect x="196" y="${hem}" width="8" height="${396 - hem}" fill="#b08a5a"/>
    <ellipse cx="200" cy="80" rx="18" ry="22" fill="#efe3cc"/>
    <path d="M160 90 L185 86 Q200 100 215 86 L240 90 L236 170 L164 170 Z" fill="${colour}"/>
    <path d="M164 170 L236 170 L${255 + (hem - 300) * 0.2} ${hem} L${145 - (hem - 300) * 0.2} ${hem} Z" fill="${colour}"/>
    <path d="M164 170 L236 170 L${255 + (hem - 300) * 0.2} ${hem} L${145 - (hem - 300) * 0.2} ${hem} Z" fill="url(#fold)"/>
    ${sleeve}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

describe("finding and splitting the dress in a photo", () => {
  it("finds dark and pale dresses, without the mannequin or its stand", async () => {
    for (const colour of ["#1f2a44", "#cfe8d8", "#b9a6d9", "#1b1b1b"]) {
      const { parts } = await analysePhoto(await photo({ colour, sleeves: "sleeveless", hem: 300 }));
      expect(parts.shoulderY, colour).toBeGreaterThanOrEqual(84);
      expect(parts.shoulderY, colour).toBeLessThanOrEqual(92);
      expect(parts.hemY, colour).toBeGreaterThanOrEqual(295);
      expect(parts.hemY, colour).toBeLessThanOrEqual(303); // the stand below the hem isn't dress
      expect(Math.abs(parts.waistY - 170), colour).toBeLessThanOrEqual(12); // within 3% of the picture
    }
  });

  it("reads sleeves: none, short, and long ones hanging beside the skirt", async () => {
    for (const sleeves of ["sleeveless", "short", "long"] as const) {
      const { parts } = await analysePhoto(await photo({ colour: "#722f37", sleeves, hem: 320 }));
      expect(sleeveStyle(parts), sleeves).toBe(sleeves);
      expect(maskArea(parts.sleeves) > 0, sleeves).toBe(sleeves !== "sleeveless");
      // Parts never overlap and together make up the dress.
      expect(maskArea(parts.sleeves) + maskArea(parts.bodice) + maskArea(parts.skirt)).toBe(maskArea(parts.garment));
    }
  });

  it("orders skirt lengths mini < midi < maxi", async () => {
    const ratios = [];
    for (const hem of [250, 310, 380]) {
      ratios.push(skirtRatio((await analysePhoto(await photo({ colour: "#1f6f50", sleeves: "short", hem }))).parts));
    }
    expect(ratios[0]).toBeLessThan(ratios[1] ?? 0);
    expect(ratios[1]).toBeLessThan(ratios[2] ?? 0);
  });

  it("lines photos up: shoulders and waist land at the same height whatever the original framing", async () => {
    const original = await photo({ colour: "#1f2a44", sleeves: "short", hem: 330 });
    // The same dress, smaller and off-centre.
    const shifted = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#dadad8" } })
      .composite([{ input: await sharp(original).resize(300, 300).toBuffer(), left: 0, top: 60 }])
      .jpeg()
      .toBuffer();
    for (const input of [original, shifted]) {
      const aligned = await alignPhoto(input);
      expect(await sharp(aligned).metadata()).toMatchObject({ width: PHOTO_WIDTH, height: PHOTO_HEIGHT });
      const { parts, scale } = await analysePhoto(aligned);
      expect(Math.abs((parts.shoulderY * scale) / PHOTO_HEIGHT - SHOULDER_Y)).toBeLessThan(0.02);
      expect(Math.abs(((parts.waistY - parts.shoulderY) * scale) / PHOTO_HEIGHT - TORSO)).toBeLessThan(0.025);
      expect(Math.abs((parts.centreX * scale) / PHOTO_WIDTH - 0.5)).toBeLessThan(0.02);
    }
  });
});

/** A synthetic shirt or panjabi: straight body, sleeves out to the sides, no waist. */
async function topPhoto({ hem, sleeveEnd }: { hem: number; sleeveEnd: number }): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#dcdcda"/>
    <path d="M160 90 L185 84 L215 84 L240 90 L240 ${hem} L160 ${hem} Z" fill="#2e3a59"/>
    <path d="M160 92 L135 ${sleeveEnd - 30} L128 ${sleeveEnd} L146 ${sleeveEnd + 2} L162 140 Z" fill="#2e3a59"/>
    <path d="M240 92 L265 ${sleeveEnd - 30} L272 ${sleeveEnd} L254 ${sleeveEnd + 2} L238 140 Z" fill="#2e3a59"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

describe("shirts and panjabis", () => {
  it("reads sleeve reach and length in shoulder widths, and lines up by the shoulders", async () => {
    const short = (await analysePhoto(await topPhoto({ hem: 250, sleeveEnd: 150 }))).parts;
    const long = (await analysePhoto(await topPhoto({ hem: 330, sleeveEnd: 260 }))).parts;
    expect(sleeveReach(short)).toBeLessThan(sleeveReach(long));
    expect(lengthRatio(short)).toBeLessThan(lengthRatio(long));

    const { parts, scale } = await analysePhoto(await alignPhoto(await topPhoto({ hem: 300, sleeveEnd: 200 }), "shoulders"));
    expect(Math.abs((parts.shoulderWidth * scale) / PHOTO_WIDTH - SHOULDERS)).toBeLessThan(0.03);
    expect(Math.abs((parts.shoulderY * scale) / PHOTO_HEIGHT - SHOULDER_Y)).toBeLessThan(0.02);
  });

  it("takes in the soft rim where the garment meets the backdrop, so no outline keeps the old colour", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
      <rect width="400" height="400" fill="#e4e4e2"/>
      <path d="M150 90 L250 90 L262 330 L138 330 Z" fill="#d9a521"/></svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).blur(2).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const garment = findGarment({ data: new Uint8Array(data), width: info.width, height: info.height });
    // Along row 200, find where the colour is halfway from backdrop to garment: it is garment.
    const blue = (x: number) => data[(200 * info.width + x) * 3 + 2] ?? 0;
    const halfway = Array.from({ length: 60 }, (_, k) => 120 + k).find((x) => blue(x) < (0xe2 + 0x21) / 2) ?? 0;
    expect(garment.data[200 * info.width + halfway]).toBe(1);
    expect(garment.data[200 * info.width + halfway - 6]).toBe(0); // the backdrop stays out
  });

  it("counts a lit shoulder of dark fabric: lighter and bluer, but the same hue", async () => {
    // A navy shirt whose right shoulder catches the studio light.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
      <rect width="400" height="400" fill="#e4e4e2"/>
      <path d="M150 90 L250 90 L262 330 L138 330 Z" fill="#1b2030"/>
      <path d="M215 90 L250 90 L252 125 Z" fill="#7b95c6"/></svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const garment = findGarment({ data: new Uint8Array(data), width: info.width, height: info.height });
    expect(garment.data[98 * info.width + 240]).toBe(1);
  });

  it("counts a button placket edged with piping as fabric, though it opens onto the neck", async () => {
    // A panjabi with a placket down the chest: garment-green inside maroon piping, open at the top.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
      <rect width="400" height="400" fill="#e4e4e2"/>
      <ellipse cx="200" cy="70" rx="18" ry="24" fill="#efe3cc"/>
      <path d="M150 90 L250 90 L262 330 L138 330 Z" fill="#5f9c4a"/>
      <rect x="184" y="76" width="32" height="90" fill="#7a1f2b"/>
      <rect x="190" y="76" width="20" height="84" fill="#5f9c4a"/></svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const garment = findGarment({ data: new Uint8Array(data), width: info.width, height: info.height });
    const on = (x: number, y: number) => garment.data[y * info.width + x];
    expect(on(200, 130)).toBe(1); // the placket
    expect(on(186, 130)).toBe(0); // its piping stays as it is
    expect(on(200, 50)).toBe(0); // the mannequin's neck isn't fabric
  });
});

describe("photos that cut the garment off", () => {
  it("recolours the fabric the picture repeats below a cut-off hem", async () => {
    // A dress photographed only down to mid-skirt: lining it up repeats the bottom edge downwards.
    const cut = await sharp(await photo({ colour: "#1f6f50", sleeves: "short", hem: 380 })).extract({ left: 0, top: 0, width: 400, height: 260 }).jpeg().toBuffer();
    const aligned = await alignGarmentPhoto(cut, "torso");
    const below = Math.round(PHOTO_HEIGHT * 0.9);
    const { data: skirt, info } = await sharp(aligned.masks.skirt.png).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    const { data: picture } = await sharp(aligned.image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const centre = Math.round(info.width / 2);
    // The repeated fabric is green in the picture, and inside the mask.
    const at = (below * info.width + centre) * 3;
    expect(picture[at + 1] ?? 0).toBeGreaterThan((picture[at] ?? 0) + 20);
    expect(skirt[below * info.width + centre]).toBeGreaterThan(200);
    // The backdrop beside it stays outside.
    expect(skirt[below * info.width + 20]).toBe(0);
  });
});

describe("cutting the dress out for try-on", () => {
  it("keeps the dress and drops the mannequin, stand and backdrop", async () => {
    const cut = await cutOutGarment(await photo({ colour: "#1f2a44", sleeves: "short", hem: 320 }));
    const { data, info } = await sharp(cut).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const alpha = (x: number, y: number) => data[(Math.round(y * (info.height - 1)) * info.width + Math.round(x * (info.width - 1))) * 4 + 3] ?? 0;
    // Trimmed to the dress: its middle is solid, the corners (backdrop) are clear.
    expect(alpha(0.5, 0.6)).toBe(255);
    expect(alpha(0, 0)).toBe(0);
    expect(alpha(1, 1)).toBe(0);
    // The mannequin head (above the shoulders) and stand (below the hem) were left behind.
    expect(info.height).toBeLessThan(250);
  });
});

describe("recolouring photos (shade)", () => {
  it("frames a customer's own photo whole: nothing cut off, on a plain backdrop, sized by the shoulders", async () => {
    // A long dress drawn near the bottom-right of a wide photo.
    const input = await sharp(await photo({ colour: "#1f6f50", sleeves: "short", hem: 380 }))
      .extend({ left: 300, right: 40, top: 0, bottom: 0, background: "#dcdcda" })
      .jpeg()
      .toBuffer();
    const framed = await frameGarmentPhoto(input);
    const { data, info } = await sharp(framed.image).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([PHOTO_WIDTH, PHOTO_HEIGHT]);
    const at = (x: number, y: number): [number, number, number] => [data[(y * info.width + x) * 3] ?? 0, data[(y * info.width + x) * 3 + 1] ?? 0, data[(y * info.width + x) * 3 + 2] ?? 0];
    // The corners are the backdrop (the photo's own grey, mannequin and stand are gone).
    for (const [x, y] of [[5, 5], [PHOTO_WIDTH - 5, 5], [5, PHOTO_HEIGHT - 5], [PHOTO_WIDTH - 5, PHOTO_HEIGHT - 5]] as const) {
      const [r, g, b] = at(x, y);
      // JPEG: within a few levels.
      expect(Math.max(Math.abs(r - BACKDROP.r), Math.abs(g - BACKDROP.g), Math.abs(b - BACKDROP.b))).toBeLessThanOrEqual(3);
    }
    // The whole dress fits: green from near the top down to near the bottom, centred.
    const green = (x: number, y: number) => {
      const [r, g, b] = at(x, y);
      return g > r + 20 && g > b + 10;
    };
    expect(green(PHOTO_WIDTH / 2, Math.round(PHOTO_HEIGHT * 0.12))).toBe(true);
    expect(green(PHOTO_WIDTH / 2, Math.round(PHOTO_HEIGHT * 0.9))).toBe(true);
    expect(framed.pictureCm.w).toBeGreaterThan(60);
    expect(framed.pictureCm.w).toBeLessThan(250);
  });

  it("gives a customer's own garment a back: every part on it, and a print area across it", async () => {
    const input = await photo({ colour: "#1f6f50", sleeves: "short", hem: 330 });
    const { regions, printAreas, back } = await ownPhotoPicture(input, "dress");
    expect(Object.keys(back.masks).sort()).toEqual(regions.map((r) => r.id).sort());
    const info = await sharp(back.image).metadata();
    expect([info.width, info.height, info.format]).toEqual([PHOTO_WIDTH, PHOTO_HEIGHT, "webp"]);
    expect(printAreas.find((a) => a.id === "whole-back")).toMatchObject({ side: "back", clipToFabric: true });
    expect(printAreas.length).toBeLessThanOrEqual(8);
  });

  it("finds a garment of several colours in a customer's photo (a jacket open over a shirt)", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
      <rect width="400" height="400" fill="#e2e2e0"/>
      <path d="M150 90 L250 90 L262 330 L138 330 Z" fill="#161616"/>
      <path d="M186 92 L214 92 L210 300 L190 300 Z" fill="#f4f1ea"/></svg>`;
    const input = await sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
    const one = (await analysePhoto(input, 400)).parts.garment;
    const several = (await analysePhoto(input, 400, "several")).parts.garment;
    const on = (mask: typeof one, x: number, y: number) => mask.data[y * mask.width + x] === 1;
    // The jacket's side and the shirt in the middle are both garment.
    expect(on(several, 165, 200)).toBe(true);
    expect(on(several, 200, 200)).toBe(true);
    expect(maskArea(several)).toBeGreaterThan(maskArea(one));
  });

  it("makes one part of a pair the AI boxed side by side (left and right sleeve → Sleeves)", async () => {
    const input = await photo({ colour: "#1f6f50", sleeves: "long", hem: 330 });
    const f = (left: number, top: number, right: number, bottom: number) => ({ left: left / 400, top: top / 400, right: right / 400, bottom: bottom / 400 });
    const hints = [
      { label: "Dress body", box: f(145, 86, 255, 332), hex: "#1f6f50" },
      { label: "Left sleeve", box: f(124, 90, 162, 254), hex: "#1f6f50" },
      { label: "Right sleeve", box: f(238, 90, 276, 254), hex: "#1f6f50" },
    ];
    const { regions } = await ownPhotoPicture(input, "dress", undefined, hints);
    expect(regions.map((r) => [r.id, r.label])).toEqual([["dress-body", "Dress body"], ["sleeves", "Sleeves"]]);
    const sleeves = regions[1];
    if (!sleeves) throw new Error("no sleeves");
    // Both sides are in it: the working mask and the PNG the design screen recolours by.
    const half = sleeves.work.width / 2;
    const side = (from: number, to: number) => sleeves.work.data.reduce((n, v, i) => n + (v === 1 && i % sleeves.work.width >= from && i % sleeves.work.width < to ? 1 : 0), 0);
    expect(side(0, half)).toBeGreaterThan(20);
    expect(side(half, sleeves.work.width)).toBeGreaterThan(20);
    expect((await sharp(sleeves.png).metadata()).channels).toBe(1);
    const png = await sharp(sleeves.png).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    expect([png.info.width, png.info.height, png.info.channels]).toEqual([PHOTO_WIDTH, PHOTO_HEIGHT, 1]);
    const lit = (from: number, to: number) => png.data.reduce((n, v, i) => n + (v >= 128 && i % PHOTO_WIDTH >= from && i % PHOTO_WIDTH < to ? 1 : 0), 0);
    expect(lit(0, PHOTO_WIDTH / 2)).toBeGreaterThan(200);
    expect(lit(PHOTO_WIDTH / 2, PHOTO_WIDTH)).toBeGreaterThan(200);
  });

  it("keeps a new colour true on dark fabric, with its folds", () => {
    // A dark navy region: brightness 0.10–0.30, with a mask.
    const rgb = [20, 25, 50, 60, 70, 110, 40, 45, 80, 200, 200, 200];
    const mask = [255, 255, 255, 0];
    const range = shadeRange(rgb, 3, mask, 1);
    expect(range.low).toBeCloseTo(luminance(20, 25, 50), 1);
    expect(range.high).toBeCloseTo(luminance(60, 70, 110), 1);
    // Dark fabric: its typical brightness shows the new colour nearly true (a white stripe stays white),
    // its darkest folds darker and its highlights brighter.
    expect(range.mid).toBeDefined();
    expect(shadeFactor(range.mid ?? 0, range)).toBeCloseTo(0.95);
    expect(shadeFactor(range.low, range)).toBeLessThan(0.95);
    expect(shadeFactor(range.high, range)).toBeGreaterThan(0.95);
    expect(shadeFactor(1, range)).toBeCloseTo(1.05);
  });

  it("stretches light fabric's light and shade over the new colour", () => {
    // A pale region: brightness 0.6–0.9.
    const rgb = [150, 155, 160, 230, 230, 232, 190, 192, 195];
    const range = shadeRange(rgb, 3, [255, 255, 255], 1);
    expect(range.mid).toBeUndefined();
    expect(shadeFactor(range.low, range)).toBeCloseTo(0.45);
    expect(shadeFactor(range.high, range)).toBeCloseTo(1.05);
  });

  it("copes with flat fabric (black) without dividing by zero", () => {
    const range = shadeRange([10, 10, 10, 10, 10, 10], 3, [255, 255], 1);
    expect(range.high - range.low).toBeGreaterThan(0.05);
    expect(Number.isFinite(shadeFactor(0.04, range))).toBe(true);
  });
});
