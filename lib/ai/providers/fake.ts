import { createHash } from "node:crypto";

import sharp from "sharp";

import { PATTERNS } from "@/lib/catalog/patterns";
import { writeGlb } from "@/lib/model3d/glb";
import { GARMENT_TYPES, styleGroupsOf } from "@/lib/catalog/garment-types";

import { knockOutWhite } from "../image-utils";
import { OPTIONS_PER_ROUND } from "../plan";
import { cleanSketchNote } from "../sketch";
import type {
  BrandLogoCheck,
  DressMatchRequest,
  GarmentModelProvider,
  ImageProvider,
  MotifRequest,
  PlannerProvider,
  PlanRequest,
  ProviderImage,
  SketchRenderer,
  TryOnPhotoCheck,
  TryOnPhotoChecker,
  TryOnProvider,
  TryOnRequest,
} from "../types";

// Deterministic stand-ins for the real providers. The default for development, tests and CI:
// no keys, no network, and the same request always gives the same answer.
//
// Testing conventions:
// - FakePlanner reports a brand logo for any photo whose dominant color is the marker red #E4002B.
// - FakePhotoChecker rejects try-on photos that are dark (mean brightness < 60) or landscape.
// - FakeSketch fills the drawn outline with a colour named in the note (dusty blue when none), and
//   returns no picture for a blank page.
// - FakeGarmentModel makes a puffy card: the garment picture on a front and back bulging out from the
//   outline, cut out by the picture's alpha.
// Real logo checks come from Gemini (lib/ai/providers/gemini.ts); real photo checks from the on-device models
// (lib/ai/providers/photo-check-local.ts).

export const FAKE_LOGO_MARKER = "#e4002b";

/** Waits `ms`, or rejects as soon as the job is aborted. */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

/** How the fake asks for a drawn motif: in words that don't name a built-in decoration (so it is drawn). */
const DRAWN: Record<string, string> = {
  flower: "rose blossom",
  star: "starry night",
  heart: "lovebird pair",
  butterfly: "monarch wings",
  leaf: "botanical fern",
  moon: "lunar crescent",
};

function bytes(seed: string): Buffer {
  return createHash("sha256").update(seed).digest();
}

const MOTIFS = [
  { word: "flower", match: /flor|flower|bloom|rose|petal/ },
  { word: "star", match: /star|sparkl|night|galax/ },
  { word: "heart", match: /heart|love|valentin/ },
  { word: "butterfly", match: /butterfl|monarch/ },
  { word: "leaf", match: /leaf|leaves|botanic|green|forest/ },
  { word: "moon", match: /moon|evening|lunar/ },
] as const;

function motifWord(text: string, fallback: number): string {
  return MOTIFS.find((m) => m.match.test(text))?.word ?? MOTIFS[fallback % MOTIFS.length]?.word ?? "flower";
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
}

export class FakePlanner implements PlannerProvider {
  readonly name = "fake";

  constructor(private readonly delayMs = 0) {}

  async detectBrandLogos(images: ProviderImage[], signal: AbortSignal): Promise<BrandLogoCheck> {
    await delay(Math.min(this.delayMs, 300), signal);
    const marker = Number.parseInt(FAKE_LOGO_MARKER.slice(1), 16);
    for (const image of images) {
      const { dominant } = await sharp(image.data).stats();
      const distance = Math.hypot(dominant.r - ((marker >> 16) & 255), dominant.g - ((marker >> 8) & 255), dominant.b - (marker & 255));
      if (distance < 48) {
        return { detected: true, label: "test brand marker" };
      }
    }
    return { detected: false };
  }

  /**
   * A plain, deterministic reading: a dress in the photo's dominant colour, filling the photo but a
   * thin margin (the cut-out then works inside it as without a box).
   */
  async readGarment(image: ProviderImage, signal: AbortSignal): Promise<unknown> {
    await delay(Math.min(this.delayMs, 300), signal);
    const { dominant } = await sharp(image.data).stats();
    const hex = `#${[dominant.r, dominant.g, dominant.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    return {
      garmentType: "dress",
      name: "Tiered midi dress",
      description: "A softly gathered dress with tiers.",
      box: { top: 10, left: 10, bottom: 990, right: 990 },
      neckline: "Strapless",
      sleeves: "Sleeveless",
      length: "Midi",
      colours: [{ name: "Main colour", hex }],
      pattern: null,
      details: ["Tiered skirt"],
      // The top third and the rest: a bodice and a skirt, both in the photo's colour.
      parts: [
        { label: "Bodice", box: { top: 10, left: 10, bottom: 360, right: 990 }, hex },
        { label: "Skirt", box: { top: 340, left: 10, bottom: 990, right: 990 }, hex },
      ],
    };
  }

  /**
   * Photo: the photo's dominant color decides the color, a hash of the photo picks the dress.
   * Description: the dress sharing the most words with the description; named colors are used.
   */
  async matchDress(request: DressMatchRequest, signal: AbortSignal): Promise<unknown> {
    await delay(this.delayMs, signal);
    const { candidates } = request;
    if (candidates.length === 0) {
      return { productId: null };
    }
    let index: number;
    let primaryColor: string | null = null;
    if (request.mode === "photo" && request.image) {
      const { dominant } = await sharp(request.image.data).stats();
      primaryColor = `#${[dominant.r, dominant.g, dominant.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      index = (bytes(request.image.data.toString("base64"))[0] ?? 0) % candidates.length;
    } else {
      const words = new Set((request.description ?? "").toLowerCase().match(/[a-z]{3,}/g) ?? []);
      const score = (c: (typeof candidates)[number]) =>
        `${c.name} ${c.category} ${c.description}`
          .toLowerCase()
          .match(/[a-z]{3,}/g)
          ?.filter((w) => words.has(w)).length ?? 0;
      const scores = candidates.map(score);
      const best = Math.max(...scores);
      index = best > 0 ? scores.indexOf(best) : (bytes(request.seed)[0] ?? 0) % candidates.length;
      const text = (request.description ?? "").toLowerCase();
      primaryColor = candidates[index]?.colors.find((c) => text.includes(c.name.toLowerCase()))?.hex ?? null;
    }
    const chosen = candidates[index];
    const others = candidates.filter((_, i) => i !== index).slice(0, 2);
    return {
      productId: chosen?.productId,
      alternatives: others.map((c) => c.productId),
      primaryColor,
      secondaryColor: null,
      pattern: null,
      styleOptions: null,
    };
  }

  async planDesign(request: PlanRequest, signal: AbortSignal): Promise<unknown> {
    await delay(this.delayMs, signal);
    const { constraints, instruction } = request;
    const text = instruction.toLowerCase();
    const seed = bytes(`${request.seed}:${text}`);
    const at = (i: number) => seed[i % seed.length] ?? 0;
    const start = request.reference ?? request.current;

    // Colors named in the instruction come first; "dark"/"light" reorder the rest.
    let palette = [...constraints.colors];
    if (/\b(dark|darker|deep|evening)\b/.test(text)) {
      palette.sort((a, b) => luminance(a.hex) - luminance(b.hex));
    } else if (/\b(light|lighter|pastel|soft)\b/.test(text)) {
      palette.sort((a, b) => luminance(b.hex) - luminance(a.hex));
    }
    const named = palette.filter((c) => text.includes(c.name.toLowerCase()));
    palette = [...named, ...palette.filter((c) => !named.includes(c))];
    const pick = (i: number, spread: number) => palette[i % Math.min(spread, palette.length)] ?? palette[0];

    const wantedPattern = PATTERNS.find((p) => constraints.patterns.includes(p.id) && text.includes(p.label.toLowerCase().replace(/s$/, "")));
    const quoted = /["“]([^"”]{1,40})["”]/.exec(instruction)?.[1] ?? null;
    const word = motifWord(text, at(0));
    const mainRegion = [...constraints.regions].reverse().find((r) => r.id === "skirt") ?? constraints.regions[0];

    const variations = Array.from({ length: OPTIONS_PER_ROUND }, (_, i) => {
      const primary = pick(named.length > 0 ? 0 : at(i + 1), named.length > 0 ? 1 : 4);
      const secondary = pick(at(i + 5) + 1, 6);
      const patternId = wantedPattern?.id ?? (i % 2 === 1 ? constraints.patterns[at(i + 9) % Math.max(constraints.patterns.length, 1)] : undefined);
      const patternColor = pick(at(i + 13) + 2, palette.length) ?? primary;
      const parts = constraints.regions.map((region, j) => {
        const color = ((j + i) % 2 === 0 ? primary : secondary)?.hex ?? start.parts.find((p) => p.regionId === region.id)?.color ?? "#ffffff";
        return {
          regionId: region.id,
          color,
          pattern: region.id === mainRegion?.id && patternId && patternColor ? { id: patternId, color: patternColor.hex } : null,
        };
      });
      // Like the real planner, style changes only when the request names an option ("long sleeves", "maxi").
      const styleOptions = Object.fromEntries(
        styleGroupsOf(constraints.garmentType).flatMap((group) => {
          const named = (constraints.styleOptions[group] ?? []).find((o) => new RegExp(`\\b${o.label.toLowerCase()}\\b`).test(text));
          return named ? [[group, named.id]] : [];
        }),
      );
      // A fabric only when the request names one ("in silk", "linen").
      const material = constraints.materials.find((m) => new RegExp(`\\b${m.label.toLowerCase().split(" ")[0]}\\b`).test(text))?.id ?? null;
      const name = primary?.name ?? "Custom";
      const mainColor = parts.find((p) => p.regionId === mainRegion?.id)?.color;
      const mainName = palette.find((c) => c.hex === mainColor)?.name ?? name;
      // Text in the color that stands out most from both garment colors.
      const contrast = (hex: string) => Math.min(...[primary, secondary].map((c) => Math.abs(luminance(hex) - luminance(c?.hex ?? "#808080"))));
      const textColor = [...palette].sort((a, b) => contrast(b.hex) - contrast(a.hex))[0]?.hex ?? "#1b1b1b";
      return {
        title: `${name} ${word} ${["classic", "bold", "soft", "statement"][i]}`,
        summary: `${mainName} ${mainRegion?.label.toLowerCase() ?? GARMENT_TYPES[constraints.garmentType].noun} with a ${word} motif.`,
        parts,
        styleOptions,
        material,
        text: quoted && constraints.layersAllowed ? { content: quoted, fontId: constraints.fonts[i % Math.max(constraints.fonts.length, 1)] ?? "inter", color: textColor } : null,
        // Like the real planner: built-in decorations where one fits (two of the four), else a drawn motif.
        ...(constraints.layersAllowed && i % 2 === 0 && constraints.decorations.some((d) => d.id === word)
          ? { decoration: { id: word, color: textColor }, motif: null }
          : { motif: constraints.layersAllowed ? { prompt: DRAWN[word] ?? `${word} motif`, color: textColor } : null }),
      };
    });
    return { variations };
  }
}

function motifSvg(word: string, color: string, seed: number): string {
  const rotate = seed % 360;
  const shapes: Record<string, string> = {
    flower: [0, 72, 144, 216, 288].map((a) => `<ellipse cx="256" cy="150" rx="62" ry="105" transform="rotate(${a} 256 256)"/>`).join("") + `<circle cx="256" cy="256" r="52" fill-opacity="0.6"/>`,
    star: `<polygon points="256,40 316,190 476,196 350,296 394,452 256,364 118,452 162,296 36,196 196,190"/>`,
    heart: `<path d="M256 450 C 60 320 40 170 140 120 C 200 90 240 120 256 160 C 272 120 312 90 372 120 C 472 170 452 320 256 450 Z"/>`,
    butterfly: `<ellipse cx="170" cy="190" rx="95" ry="120"/><ellipse cx="342" cy="190" rx="95" ry="120"/><ellipse cx="190" cy="350" rx="70" ry="85"/><ellipse cx="322" cy="350" rx="70" ry="85"/><rect x="246" y="130" width="20" height="300" rx="10"/>`,
    leaf: `<path d="M256 470 C 90 360 90 140 256 40 C 422 140 422 360 256 470 Z"/><rect x="250" y="120" width="12" height="340" fill-opacity="0.5"/>`,
    moon: `<path d="M330 60 A 200 200 0 1 0 330 452 A 160 160 0 1 1 330 60 Z"/>`,
  };
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">` +
    `<g fill="${color}" transform="rotate(${rotate} 256 256)">${shapes[word] ?? shapes.flower}</g></svg>`
  );
}

/** Rejects try-on photos that are dark (mean brightness < 60) or landscape; accepts the rest. */
export class FakePhotoChecker implements TryOnPhotoChecker {
  readonly name = "fake";

  constructor(private readonly delayMs = 0) {}

  async checkTryOnPhoto(image: ProviderImage, signal: AbortSignal): Promise<TryOnPhotoCheck> {
    await delay(Math.min(this.delayMs, 300), signal);
    const { channels } = await sharp(image.data).greyscale().stats();
    const brightness = channels[0]?.mean ?? 0;
    // Finds "a person" in any photo except a nearly black one (like the real check, only that refuses).
    return {
      onePerson: true,
      facingForward: true,
      goodLight: brightness >= 60,
      bodyVisible: brightness >= 20,
    };
  }
}

export class FakeImage implements ImageProvider {
  readonly name = "fake";

  constructor(private readonly delayMs = 0) {}

  async generateMotif(request: MotifRequest, signal: AbortSignal): Promise<Buffer> {
    await delay(Math.round(this.delayMs / 4), signal);
    const color = /^#[0-9a-f]{6}$/i.test(request.color) ? request.color : "#333333";
    const word = motifWord(request.prompt.toLowerCase(), request.seed);
    return sharp(Buffer.from(motifSvg(word, color, request.seed))).png().toBuffer();
  }
}

/**
 * Lays the garment over the middle of the photo. Obviously not a real try-on, but deterministic,
 * private and instant, which is what development and tests need.
 */
export class FakeTryOn implements TryOnProvider {
  readonly name = "fake";

  constructor(private readonly delayMs = 0) {}

  async tryOn(request: TryOnRequest, signal: AbortSignal): Promise<Buffer> {
    await delay(this.delayMs, signal);
    const person = sharp(request.person.data);
    const { width = 600, height = 800 } = await person.metadata();
    const garmentWidth = Math.round(width * 0.55);
    const garment = await sharp(await knockOutWhite(request.garment.data))
      .resize({ width: garmentWidth, height: Math.round(height * 0.62), fit: "inside" })
      .png()
      .toBuffer();
    const placed = await sharp(garment).metadata();
    return person
      .composite([{ input: garment, left: Math.round((width - (placed.width ?? garmentWidth)) / 2), top: Math.round(height * 0.2) }])
      .png()
      .toBuffer();
  }
}

/** Colour words the fake sketch renderer understands in a note. */
const FABRIC_COLOURS: [RegExp, [number, number, number]][] = [
  [/\b(maroon|burgundy)\b/, [122, 30, 48]],
  [/\bred\b/, [190, 40, 45]],
  [/\bnavy\b/, [31, 42, 68]],
  [/\bteal\b/, [30, 120, 120]],
  [/\bblue\b/, [60, 100, 180]],
  [/\bmint\b/, [170, 220, 195]],
  [/\bgreen\b/, [50, 125, 80]],
  [/\byellow\b/, [235, 200, 60]],
  [/\b(gold|golden)\b/, [205, 160, 60]],
  [/\borange\b/, [225, 120, 50]],
  [/\bpink\b/, [225, 140, 170]],
  [/\b(purple|lilac|violet)\b/, [140, 100, 180]],
  [/\bbrown\b/, [120, 80, 50]],
  [/\b(black)\b/, [35, 35, 38]],
  [/\b(grey|gray)\b/, [130, 130, 135]],
  [/\b(ivory|cream|white)\b/, [240, 232, 214]],
];
const DEFAULT_FABRIC: [number, number, number] = [143, 163, 200];
const STUDIO: [number, number, number] = [241, 240, 237];

/** The fabric colour a note names (its first colour word), or dusty blue. */
export function fakeFabricColour(note: string | null): [number, number, number] {
  const words = (cleanSketchNote(note) ?? "").toLowerCase();
  return FABRIC_COLOURS.find(([pattern]) => pattern.test(words))?.[1] ?? DEFAULT_FABRIC;
}

/**
 * Fills the garment drawn in a sketch: the paper reachable from the picture's edge becomes a studio
 * backdrop, everything inside the drawn outline becomes fabric of the note's colour, shaded by the pencil
 * lines. Obviously not a real rendering, but deterministic and instant. A blank page gives no picture.
 */
export class FakeSketch implements SketchRenderer {
  readonly name = "fake";

  constructor(private readonly delayMs = 0) {}

  async renderSketch(sketch: ProviderImage, note: string | null, signal: AbortSignal, variant = 0): Promise<Buffer | null> {
    await delay(Math.round(this.delayMs / 2), signal);
    const { data, info } = await sharp(sketch.data)
      .rotate()
      .resize(768, 1024, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width, height } = info;
    const paper = (p: number) => (data[p] ?? 0) >= 200;
    // The paper around the drawing: light pixels joined to the picture's edge.
    const outside = new Uint8Array(width * height);
    const stack: number[] = [];
    for (let x = 0; x < width; x += 1) stack.push(x, (height - 1) * width + x);
    for (let y = 0; y < height; y += 1) stack.push(y * width, y * width + width - 1);
    while (stack.length > 0) {
      const p = stack.pop() ?? 0;
      if (outside[p] || !paper(p)) continue;
      outside[p] = 1;
      const x = p % width;
      if (x > 0) stack.push(p - 1);
      if (x < width - 1) stack.push(p + 1);
      if (p >= width) stack.push(p - width);
      if (p + width < width * height) stack.push(p + width);
    }
    let drawn = 0;
    for (let p = 0; p < width * height; p += 1) drawn += outside[p] ? 0 : 1;
    if (drawn < width * height * 0.01) return null;
    // Each rendering a little lighter or darker than the last, so a set of them differs.
    const tone = [1, 1.15, 0.85][variant % 3] ?? 1;
    const fabric = fakeFabricColour(note).map((c) => Math.min(255, c * tone));
    const rgb = Buffer.alloc(width * height * 3);
    for (let p = 0; p < width * height; p += 1) {
      const shade = outside[p] ? 1 : 0.55 + 0.45 * ((data[p] ?? 0) / 255);
      const colour = outside[p] ? STUDIO : fabric;
      for (let c = 0; c < 3; c += 1) rgb[p * 3 + c] = Math.round((colour[c] ?? 0) * shade);
    }
    return sharp(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer();
  }
}

/** The fake 3D model's grid (columns × rows) and how far its middle bulges, a share of its width. */
const CARD_GRID = [16, 24] as const;
const CARD_BULGE = 0.18;

export class FakeGarmentModel implements GarmentModelProvider {
  readonly name = "fake";

  constructor(private readonly delayMs = 0) {}

  async buildModel(garment: ProviderImage, signal: AbortSignal): Promise<Buffer> {
    await delay(this.delayMs, signal);
    // The garment alone (transparent around it), at most 512 px: the card's texture.
    const texture = await sharp(garment.data).ensureAlpha().trim({ threshold: 0 }).resize(512, 512, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
    const { width = 1, height = 1 } = await sharp(texture).metadata();
    // 1.2 m tall, as wide as the picture says; the front at +z, the back at -z.
    const tall = 1.2;
    const wide = (tall * width) / height;
    const [cols, rows] = CARD_GRID;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (const side of [1, -1]) {
      const first = positions.length / 3;
      for (let r = 0; r <= rows; r += 1) {
        for (let c = 0; c <= cols; c += 1) {
          const u = c / cols;
          const v = r / rows;
          const across = 2 * u - 1;
          positions.push((u - 0.5) * wide, (0.5 - v) * tall + tall / 2, side * CARD_BULGE * wide * Math.sqrt(Math.max(0, 1 - across * across)));
          uvs.push(u, v);
        }
      }
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const a = first + r * (cols + 1) + c;
          const b = a + cols + 1;
          // Facing outwards on both sides.
          if (side > 0) indices.push(a, b, a + 1, a + 1, b, b + 1);
          else indices.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    }
    return writeGlb({ positions: Float32Array.from(positions), uvs: Float32Array.from(uvs), indices: Uint32Array.from(indices), texture });
  }
}

