import sharp from "sharp";

import { BACKDROP, frameGarmentPhoto, PHOTO_HEIGHT, PHOTO_WIDTH, type AlignBy } from "./align";
import { SegmentationError, toLab, type Mask, type Matte } from "./segment";

// The back of a customer's own garment drawn by an image model from its front picture (lib/own-dress,
// GarmentBackProvider), instead of the front mirrored (back.ts), which looked just like the front: the
// same pocket shape, a hood seen from the front, drawstring shadows. The drawing is untrusted: it's cut
// out, scaled and placed onto exactly the box the mirrored front takes on the picture, so the two sides
// line up, and only kept when its outline matches the front's and its colours are the front's colours
// (an image model may add a mannequin, legs or a differently coloured cuff). The back's parts are the
// mirrored front's parts, fitted to the drawn outline. Pure checks (backMatches, fitParts), sharp at the edge.

/** What an image model drew, and a segmentation model's matte of it when there is one. */
export type DrawnBack = { image: Buffer; matte: Matte | null };

/** The outline must cover about the same area as the mirrored front's, once both fill the same box. */
const MIN_OVERLAP = 0.8;
/** Width ÷ height of the drawn garment against the front's: a mannequin's head or legs change it. */
const MAX_ASPECT_CHANGE = 0.2;
/** Share of the drawn garment whose colour is one of the front's. */
const MIN_SAME_COLOURS = 0.85;
/** How far (Lab, lightness counting half: lighting differs between the photo and a drawing) is still the same colour. */
const SAME_COLOUR = 14;

type Box = { left: number; top: number; width: number; height: number };

function boxOf(alpha: Uint8Array, width: number, height: number): Box | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((alpha[y * width + x] ?? 0) < 128) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return x1 < x0 ? null : { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function labDistance(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(((a[0] ?? 0) - (b[0] ?? 0)) * 0.5, (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0));
}

/** Lab colours of up to `count` garment pixels, spread evenly. */
function samples(rgb: Uint8Array, alpha: Uint8Array, count: number): number[][] {
  const inside: number[] = [];
  for (let p = 0; p < alpha.length; p += 1) if ((alpha[p] ?? 0) >= 200) inside.push(p);
  const step = Math.max(1, Math.floor(inside.length / count));
  const out: number[][] = [];
  for (let i = 0; i < inside.length; i += step) {
    const p = inside[i] ?? 0;
    out.push(toLab(rgb[p * 3] ?? 0, rgb[p * 3 + 1] ?? 0, rgb[p * 3 + 2] ?? 0));
  }
  return out;
}

export type BackCheck = { overlap: number; aspectChange: number; sameColours: number; ok: boolean };

/**
 * Whether a drawn back (already fitted onto the mirrored front's box) is the same garment: the same
 * outline, and colours the front has. All arrays are the same picture size: RGB and 0–255 alphas.
 */
export function backMatches(
  front: { rgb: Uint8Array; alpha: Uint8Array },
  back: { rgb: Uint8Array; alpha: Uint8Array },
  aspectChange: number,
): BackCheck {
  let both = 0;
  let either = 0;
  for (let p = 0; p < front.alpha.length; p += 1) {
    const f = (front.alpha[p] ?? 0) >= 128;
    const b = (back.alpha[p] ?? 0) >= 128;
    if (f && b) both += 1;
    if (f || b) either += 1;
  }
  const overlap = either > 0 ? both / either : 0;
  const palette = samples(front.rgb, front.alpha, 1500);
  const drawn = samples(back.rgb, back.alpha, 1500);
  let same = 0;
  for (const colour of drawn) {
    if (palette.some((c) => labDistance(c, colour) <= SAME_COLOUR)) same += 1;
  }
  const sameColours = drawn.length > 0 ? same / drawn.length : 0;
  return { overlap, aspectChange, sameColours, ok: overlap >= MIN_OVERLAP && aspectChange <= MAX_ASPECT_CHANGE && sameColours >= MIN_SAME_COLOURS };
}

/**
 * The back's parts: each garment pixel of the drawn back goes to the mirrored front part most present
 * there; pixels no part covers (the drawn outline differs a little) to the nearest part, spreading out
 * from the parts within the garment. Returns one 0–255 alpha per part (the drawn back's own alpha where
 * the part is).
 */
export function fitParts(backAlpha: Uint8Array, parts: readonly Uint8Array[], width: number, height: number): Uint8Array[] {
  const owner = new Int16Array(width * height).fill(-1);
  const queue: number[] = [];
  for (let p = 0; p < owner.length; p += 1) {
    if ((backAlpha[p] ?? 0) === 0) continue;
    let best = 0;
    for (const [i, part] of parts.entries()) {
      const a = part[p] ?? 0;
      if (a > best) {
        best = a;
        owner[p] = i;
      }
    }
    if ((owner[p] ?? -1) >= 0) queue.push(p);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const p = queue[head] ?? 0;
    const x = p % width;
    for (const q of [p - width, p + width, x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1]) {
      if (q < 0 || q >= owner.length || (owner[q] ?? -1) >= 0 || (backAlpha[q] ?? 0) === 0) continue;
      owner[q] = owner[p] ?? -1;
      queue.push(q);
    }
  }
  return parts.map((_, i) => Uint8Array.from(backAlpha, (a, p) => (owner[p] === i ? a : 0)));
}

/** Flips each row of a single-channel picture left to right (the front's outline seen from behind). */
function mirror(alpha: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(alpha.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) out[y * width + (width - 1 - x)] = alpha[y * width + x] ?? 0;
  }
  return out;
}

export type DrawnBackPicture = { image: Buffer; masks: { id: string; png: Buffer; work: Mask }[]; check: BackCheck };

/**
 * A drawn back made into the template's back picture: cut out, fitted onto the mirrored front's box and
 * checked. `front` is the framed front (picture and its garment alpha, PHOTO size); `mirroredParts` the
 * back masks the mirrored back has (back.ts: the parts the back keeps, already in back geometry).
 * Returns the picture and its part masks, or null (with the check, when one was made) if it doesn't
 * match the front.
 */
export async function drawnBackPicture(
  drawn: DrawnBack,
  alignBy: AlignBy,
  front: { image: Buffer; alpha: Buffer },
  mirroredParts: readonly { id: string; png: Buffer }[],
): Promise<{ picture: DrawnBackPicture | null; check: BackCheck | null }> {
  const W = PHOTO_WIDTH;
  const H = PHOTO_HEIGHT;
  let framed;
  try {
    framed = await frameGarmentPhoto(drawn.image, alignBy, undefined, undefined, drawn.matte ?? undefined);
  } catch (error) {
    if (error instanceof SegmentationError) return { picture: null, check: null };
    throw error;
  }
  const grey = async (png: Buffer) => new Uint8Array(await sharp(png).resize(W, H, { fit: "fill" }).extractChannel(0).raw().toBuffer());
  const rgbOf = async (image: Buffer) => new Uint8Array(await sharp(image).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer());
  const frontAlpha = mirror(await grey(front.alpha), W, H);
  const frontRgb = await rgbOf(await sharp(front.image).flop().toBuffer());
  const drawnAlpha = await grey(framed.alpha);
  const fb = boxOf(frontAlpha, W, H);
  const db = boxOf(drawnAlpha, W, H);
  if (!fb || !db) return { picture: null, check: null };
  const aspectChange = Math.abs(db.width / db.height / (fb.width / fb.height) - 1);

  // The drawn garment onto exactly the front's box: the two sides of the garment line up.
  // (Two pipelines: sharp keeps only the last resize of one.)
  const place = async (image: Buffer, background: { r: number; g: number; b: number }) => {
    const full = await sharp(image).resize(W, H, { fit: "fill" }).toBuffer();
    const fitted = await sharp(full).extract(db).resize(fb.width, fb.height, { fit: "fill" }).toBuffer();
    const placed = await sharp({ create: { width: W, height: H, channels: 3, background } }).composite([{ input: fitted, left: fb.left, top: fb.top }]).png().toBuffer();
    return placed;
  };
  // (Explicit channels: a composite may come back with an alpha channel.)
  const backRgb = new Uint8Array(await sharp(await place(framed.image, BACKDROP)).removeAlpha().raw().toBuffer());
  const backAlpha = new Uint8Array(await sharp(await place(framed.alpha, { r: 0, g: 0, b: 0 })).extractChannel(0).raw().toBuffer());

  const check = backMatches({ rgb: frontRgb, alpha: frontAlpha }, { rgb: backRgb, alpha: backAlpha }, aspectChange);
  if (!check.ok) return { picture: null, check };

  // Outside the outline: the studio backdrop (the drawing's own background may differ a little).
  const rgb = new Uint8Array(W * H * 3);
  for (let p = 0; p < W * H; p += 1) {
    const a = (backAlpha[p] ?? 0) / 255;
    rgb[p * 3] = Math.round((backRgb[p * 3] ?? 0) * a + BACKDROP.r * (1 - a));
    rgb[p * 3 + 1] = Math.round((backRgb[p * 3 + 1] ?? 0) * a + BACKDROP.g * (1 - a));
    rgb[p * 3 + 2] = Math.round((backRgb[p * 3 + 2] ?? 0) * a + BACKDROP.b * (1 - a));
  }
  const image = await sharp(Buffer.from(rgb), { raw: { width: W, height: H, channels: 3 } }).webp({ quality: 90 }).toBuffer();
  const parts = fitParts(backAlpha, await Promise.all(mirroredParts.map((p) => grey(p.png))), W, H);
  const workW = 400;
  const workH = Math.round((workW * H) / W);
  const masks = [];
  for (const [i, alpha] of parts.entries()) {
    const part = mirroredParts[i];
    if (!part || !alpha.some((v) => v > 0)) continue;
    const png = await sharp(Buffer.from(alpha), { raw: { width: W, height: H, channels: 1 } }).toColourspace("b-w").png({ compressionLevel: 9 }).toBuffer();
    const small = await sharp(png).resize(workW, workH, { fit: "fill" }).extractChannel(0).raw().toBuffer();
    masks.push({ id: part.id, png, work: { data: Uint8Array.from(small, (v) => (v >= 128 ? 1 : 0)), width: workW, height: workH } });
  }
  return { picture: { image, masks, check }, check };
}
