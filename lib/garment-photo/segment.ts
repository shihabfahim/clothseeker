// Finds the dress in a catalogue photo (dress on a mannequin, plain studio background) and splits it
// into sleeves, bodice and skirt, so photos can be recoloured part by part.
// Pure functions over raw RGB pixels: no I/O, deterministic, unit-testable.

export type RgbImage = { data: Uint8Array; width: number; height: number };
export type Mask = { data: Uint8Array; width: number; height: number };
/**
 * A segmentation model's answer for a photo: how sure it is, 0–255 per pixel, that the pixel belongs to the
 * main object (the garment; a hanger or stand may be included). Any size: it is scaled to the photo.
 */
export type Matte = { width: number; height: number; alpha: Uint8Array };

export type GarmentParts = {
  garment: Mask;
  sleeves: Mask;
  bodice: Mask;
  skirt: Mask;
  /** Measurements in pixels of the input image. */
  shoulderY: number;
  waistY: number;
  hemY: number;
  centreX: number;
  /** Width across the shoulders (5% of the way down), a size yardstick for shirts and panjabis. */
  shoulderWidth: number;
  /** Lowest row reached by a sleeve, or null when there are no sleeves. */
  sleeveBottomY: number | null;
};

export class SegmentationError extends Error {
  override readonly name = "SegmentationError";
}

// ─── colour ──────────────────────────────────────────────────────────────────

type Lab = [number, number, number];

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function toLab(r: number, g: number, b: number): Lab {
  const [lr, lg, lb] = [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  const x = (0.4124 * lr + 0.3576 * lg + 0.1805 * lb) / 0.95047;
  const y = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
  const z = (0.0193 * lr + 0.1192 * lg + 0.9505 * lb) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function labImage(image: RgbImage): Float32Array {
  const n = image.width * image.height;
  const lab = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const [l, a, b] = toLab(image.data[i * 3] ?? 0, image.data[i * 3 + 1] ?? 0, image.data[i * 3 + 2] ?? 0);
    lab[i * 3] = l;
    lab[i * 3 + 1] = a;
    lab[i * 3 + 2] = b;
  }
  return lab;
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

// ─── masks ───────────────────────────────────────────────────────────────────

export function emptyMask(width: number, height: number): Mask {
  return { data: new Uint8Array(width * height), width, height };
}

export function maskArea(mask: Mask): number {
  let area = 0;
  for (const v of mask.data) if (v) area += 1;
  return area;
}

/** Keeps only the largest 4-connected component of `mask`. */
function largestComponent(mask: Mask): Mask {
  const { width, height } = mask;
  const labels = new Int32Array(width * height);
  const stack: number[] = [];
  let best = 0;
  let bestSize = 0;
  let label = 0;
  for (let start = 0; start < mask.data.length; start += 1) {
    if (!mask.data[start] || labels[start]) continue;
    label += 1;
    let size = 0;
    stack.push(start);
    labels[start] = label;
    while (stack.length > 0) {
      const i = stack.pop() ?? 0;
      size += 1;
      const x = i % width;
      for (const j of [i - width, i + width, x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < mask.data.length && mask.data[j] && !labels[j]) {
          labels[j] = label;
          stack.push(j);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = label;
    }
  }
  const out = emptyMask(width, height);
  // Nothing at all stays nothing (unlabelled pixels would otherwise match `best` = 0 and fill the mask).
  if (bestSize === 0) return out;
  for (let i = 0; i < out.data.length; i += 1) out.data[i] = labels[i] === best ? 1 : 0;
  return out;
}

/**
 * Fills enclosed holes smaller than `maxHole` pixels (seams, buttons, shadows inside the dress). Kept
 * small, so the background showing between a hanging sleeve and the body stays open.
 */
function fillSmallHoles(mask: Mask, maxHole: number): Mask {
  const { width, height } = mask;
  const out = { ...mask, data: Uint8Array.from(mask.data) };
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  for (let start = 0; start < mask.data.length; start += 1) {
    if (mask.data[start] || seen[start]) continue;
    const region: number[] = [];
    let touchesEdge = false;
    stack.push(start);
    seen[start] = 1;
    while (stack.length > 0) {
      const i = stack.pop() ?? 0;
      region.push(i);
      const x = i % width;
      const y = Math.floor(i / width);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesEdge = true;
      for (const j of [i - width, i + width, x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < mask.data.length && !mask.data[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (!touchesEdge && region.length <= maxHole) {
      for (const i of region) out.data[i] = 1;
    }
  }
  return out;
}

/**
 * Adds the pieces of dress-coloured fabric that trim cuts off from the rest: a button placket edged with
 * piping, a panel between two rows of embroidery. They aren't holes (a placket opens onto the collar and
 * the neck), so fillSmallHoles leaves them out. A piece counts when it is big enough and nearly all of it
 * lies between the garment's left and right edges in its rows.
 */
function withEnclosedPieces(garment: Mask, dressColoured: Mask, minSize: number): Mask {
  const { width, height } = garment;
  const first = new Int32Array(height).fill(-1);
  const last = new Int32Array(height).fill(-1);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!garment.data[y * width + x]) continue;
      if (first[y] === -1) first[y] = x;
      last[y] = x;
    }
  }
  const out = { ...garment, data: Uint8Array.from(garment.data) };
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  for (let start = 0; start < garment.data.length; start += 1) {
    if (!dressColoured.data[start] || garment.data[start] || seen[start]) continue;
    const piece: number[] = [];
    let enclosed = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length > 0) {
      const i = stack.pop() ?? 0;
      piece.push(i);
      const x = i % width;
      const y = Math.floor(i / width);
      if (x > (first[y] ?? -1) && x < (last[y] ?? -1)) enclosed += 1;
      for (const j of [i - width, i + width, x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < garment.data.length && dressColoured.data[j] && !garment.data[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (piece.length >= minSize && enclosed >= piece.length * 0.8) for (const i of piece) out.data[i] = 1;
  }
  return out;
}

/** Removes specks: a pixel stays only if most of its 3×3 neighbourhood agrees. */
function smooth(mask: Mask): Mask {
  const { width, height } = mask;
  const out = emptyMask(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let on = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = Math.min(width - 1, Math.max(0, x + dx));
          const yy = Math.min(height - 1, Math.max(0, y + dy));
          on += mask.data[yy * width + xx] ?? 0;
        }
      }
      out.data[y * width + x] = on >= 5 ? 1 : 0;
    }
  }
  return out;
}

// ─── finding the dress ───────────────────────────────────────────────────────

/** Least-squares plane v = c0 + c1·x + c2·y through the samples (studio backgrounds are gradients). */
function fitPlane(samples: readonly [number, number, number][]): [number, number, number] {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sv = 0, sxv = 0, syv = 0;
  for (const [x, y, v] of samples) {
    n += 1; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sv += v; sxv += x * v; syv += y * v;
  }
  // Solve the 3×3 normal equations with Cramer's rule.
  const det3 = (a: number[]) =>
    (a[0] ?? 0) * ((a[4] ?? 0) * (a[8] ?? 0) - (a[5] ?? 0) * (a[7] ?? 0)) -
    (a[1] ?? 0) * ((a[3] ?? 0) * (a[8] ?? 0) - (a[5] ?? 0) * (a[6] ?? 0)) +
    (a[2] ?? 0) * ((a[3] ?? 0) * (a[7] ?? 0) - (a[4] ?? 0) * (a[6] ?? 0));
  const m = [n, sx, sy, sx, sxx, sxy, sy, sxy, syy];
  const d = det3(m);
  if (Math.abs(d) < 1e-9) return [sv / Math.max(1, n), 0, 0];
  const col = (k: number) => m.map((v, i) => (i % 3 === k ? [sv, sxv, syv][Math.floor(i / 3)] ?? 0 : v));
  return [det3(col(0)) / d, det3(col(1)) / d, det3(col(2)) / d];
}

/** How many runs of at least `minRun` pixels row `y` of `mask` has. */
function pieces(mask: Mask, y: number, minRun: number): number {
  let count = 0;
  let run = 0;
  for (let x = 0; x <= mask.width; x += 1) {
    if (x < mask.width && mask.data[y * mask.width + x]) {
      run += 1;
      continue;
    }
    if (run >= minRun) count += 1;
    run = 0;
  }
  return count;
}

/** Drops thin rows at the top and bottom (mannequin neck knob, stand pole) that match the dress colour. */
function trimThinEnds(mask: Mask): Mask {
  const { width, height } = mask;
  const widths: number[] = [];
  for (let y = 0; y < height; y += 1) {
    let w = 0;
    for (let x = 0; x < width; x += 1) w += mask.data[y * width + x] ?? 0;
    widths.push(w);
  }
  const widest = Math.max(...widths);
  const widestY = widths.indexOf(widest);
  const thin = widest * 0.14;
  const out = { ...mask, data: Uint8Array.from(mask.data) };
  // Below the dress: the first thin row under the widest part starts the stand.
  for (let y = widestY; y < height; y += 1) {
    if ((widths[y] ?? 0) < thin) {
      out.data.fill(0, y * width);
      break;
    }
  }
  // Above it: clear thin rows from the top until the dress gets wide. A neck knob is one piece in the
  // middle; two pieces side by side are the tops of the shoulders either side of a collar, and stay.
  for (let y = 0; y < widestY; y += 1) {
    if ((widths[y] ?? 0) >= thin || pieces(mask, y, 3) >= 2) break;
    out.data.fill(0, y * width, (y + 1) * width);
  }
  return out;
}

/** The main colours among Lab samples: a small k-means, keeping clusters with at least `minShare` of them. */
function mainColours(samples: readonly Lab[], k: number, minShare: number): Lab[] {
  if (samples.length === 0) return [];
  const distance = (a: Lab, b: Lab) => Math.hypot((a[0] - b[0]) * 0.6, a[1] - b[1], a[2] - b[2]);
  // Start from samples spread across the range of lightness (the clearest difference between fabrics).
  const sorted = [...samples].sort((a, b) => a[0] - b[0]);
  let centres: Lab[] = Array.from({ length: k }, (_, i) => sorted[Math.floor(((i + 0.5) / k) * sorted.length)] ?? samples[0] ?? [0, 0, 0]);
  let counts: number[] = [];
  for (let round = 0; round < 8; round += 1) {
    const sums: Lab[] = centres.map(() => [0, 0, 0]);
    counts = centres.map(() => 0);
    for (const c of samples) {
      let best = 0;
      centres.forEach((m, i) => {
        if (distance(c, m) < distance(c, centres[best] ?? m)) best = i;
      });
      counts[best] = (counts[best] ?? 0) + 1;
      const sum = sums[best];
      if (sum) sums[best] = [sum[0] + c[0], sum[1] + c[1], sum[2] + c[2]];
    }
    centres = centres.map((m, i) => {
      const n = counts[i] ?? 0;
      const sum = sums[i];
      return n > 0 && sum ? [sum[0] / n, sum[1] / n, sum[2] / n] : m;
    });
  }
  return centres.filter((_, i) => (counts[i] ?? 0) >= samples.length * minShare);
}

/**
 * The dress as a mask. The background is modelled from the image border (as a gentle gradient); the
 * dress colour comes from the central column, between the mannequin's neck and its stand. A pixel is
 * dress when it stands out from the background and is close to the dress colour. Lightness counts
 * for little, so folds and shadows stay in and pale dresses are told apart by their tint.
 *
 * `colours: "several"` (a customer's own photo, where a jacket can be open over a shirt): the colours are
 * sampled across the middle of the garment instead of a thin column, and a pixel close to any of its
 * main colours counts.
 */
export function findGarment(image: RgbImage, options: { colours?: "one" | "several" } = {}): Mask {
  const { width, height } = image;
  const lab = labImage(image);
  const at = (x: number, y: number) => (y * width + x) * 3;

  const border: [number, number, number][][] = [[], [], []];
  const edge = Math.max(2, Math.round(Math.min(width, height) * 0.03));
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width; x += 3) {
      if (x < edge || y < edge || x >= width - edge || y >= height - edge) {
        for (let k = 0; k < 3; k += 1) border[k]?.push([x / width, y / height, lab[at(x, y) + k] ?? 0]);
      }
    }
  }
  const planes = border.map(fitPlane);
  const bgAt = (x: number, y: number, k: number) => {
    const [c0, c1, c2] = planes[k] ?? [0, 0, 0];
    return c0 + c1 * (x / width) + c2 * (y / height);
  };
  const toBg = (x: number, y: number) => {
    const i = at(x, y);
    return Math.hypot(((lab[i] ?? 0) - bgAt(x, y, 0)) * 0.4, (lab[i + 1] ?? 0) - bgAt(x, y, 1), (lab[i + 2] ?? 0) - bgAt(x, y, 2));
  };

  // Central column: what differs from the background; the middle of its extent is dress. A customer's
  // photo needn't be centred: there the column is where most of what isn't background is.
  let middle = 0.5;
  if (options.colours === "several") {
    const mass: number[] = [];
    for (let x = edge; x < width - edge; x += 1) {
      let n = 0;
      for (let y = edge; y < height - edge; y += 3) if (toBg(x, y) > 8) n += 1;
      for (let k = 0; k < n; k += 1) mass.push(x);
    }
    if (mass.length > 0) middle = (mass[Math.floor(mass.length / 2)] ?? width / 2) / width;
  }
  const column: number[] = [];
  const x0 = Math.round(width * (middle - 0.02));
  const x1 = Math.round(width * (middle + 0.02));
  for (let y = 0; y < height; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (toBg(x, y) > 5) column.push(y);
    }
  }
  if (column.length < height * 0.05) throw new SegmentationError("No dress found in the middle of the photo");
  const top = column[Math.floor(column.length * 0.35)] ?? 0;
  const bottom = column[Math.floor(column.length * 0.65)] ?? height;
  const samples: number[][] = [[], [], []];
  for (let y = top; y <= bottom; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (toBg(x, y) > 5) for (let k = 0; k < 3; k += 1) samples[k]?.push(lab[at(x, y) + k] ?? 0);
    }
  }
  const dress = samples.map(median);
  const dressL = dress[0] ?? 0;
  // Several colours: the middle half of the garment's width, between the same rows.
  const colours: Lab[] = [];
  if (options.colours === "several") {
    const spread: Lab[] = [];
    for (let y = top; y <= bottom; y += 2) {
      for (let x = Math.max(0, Math.round(width * (middle - 0.25))); x <= Math.min(width - 1, width * (middle + 0.25)); x += 2) {
        const i = at(x, y);
        if (toBg(x, y) > 8) spread.push([lab[i] ?? 0, lab[i + 1] ?? 0, lab[i + 2] ?? 0]);
      }
    }
    colours.push(...mainColours(spread, 3, 0.12));
  }
  const contrast = Math.hypot((dressL - bgAt(0.5 * width, 0.5 * height, 0)) * 0.4, (dress[1] ?? 0) - bgAt(0.5 * width, 0.5 * height, 1), (dress[2] ?? 0) - bgAt(0.5 * width, 0.5 * height, 2));
  const bgThreshold = Math.max(4, contrast * 0.4);
  // Colourless fabric (black, white) can only be told apart by its lightness; coloured fabric by its tint.
  const dressChroma = Math.hypot(dress[1] ?? 0, dress[2] ?? 0);
  const lightnessWeight = dressChroma < 12 ? 0.6 : dressL < 35 ? 0.15 : 0.3;
  const dressThreshold = Math.max(8, Math.min(28, contrast * 0.85));

  // Light falling on coloured fabric (a shoulder lit from above) makes it lighter and more saturated,
  // but keeps its hue: such pixels count too. Dark fabric (navy) looks nearly grey in its median, yet
  // its hue holds and its lit parts are much more saturated. Not for faint light colours (beige,
  // pastels), whose hue a cream mannequin can share, nor black, which has no hue.
  const dressHue = Math.atan2(dress[2] ?? 0, dress[1] ?? 0);
  const hued = dressChroma >= 20 || (dressL < 35 && dressChroma >= 8);
  const sameHue = (i: number) => {
    if (!hued) return false;
    const a = lab[i + 1] ?? 0;
    const b = lab[i + 2] ?? 0;
    const chroma = Math.hypot(a, b);
    if (chroma < Math.max(12, dressChroma * 0.6) || chroma > Math.max(dressChroma * 1.8, 40)) return false;
    const turn = Math.abs(Math.atan2(b, a) - dressHue);
    return Math.min(turn, 2 * Math.PI - turn) < (12 * Math.PI) / 180;
  };

  const mask = emptyMask(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = at(x, y);
      const toDress = Math.hypot(((lab[i] ?? 0) - dressL) * lightnessWeight, (lab[i + 1] ?? 0) - (dress[1] ?? 0), (lab[i + 2] ?? 0) - (dress[2] ?? 0));
      const toAnother = colours.some((c) => Math.hypot(((lab[i] ?? 0) - c[0]) * 0.4, (lab[i + 1] ?? 0) - c[1], (lab[i + 2] ?? 0) - c[2]) < dressThreshold);
      mask.data[y * width + x] = toBg(x, y) > bgThreshold && (toDress < dressThreshold || toAnother || sameHue(i)) ? 1 : 0;
    }
  }
  // Closing fills notches along the edge (highlights on pale fabric); gaps beside hanging sleeves are wider.
  const radius = Math.max(1, Math.round(width / 200));
  const smoothed = smooth(mask);
  let garment = fillSmallHoles(close(largestComponent(trimThinEnds(largestComponent(smoothed))), radius), Math.round(width * height * 0.004));
  garment = fillSmallHoles(withEnclosedPieces(garment, smoothed, Math.round(width * height * 0.0005)), Math.round(width * height * 0.004));
  if (options.colours === "several") {
    // A pale shirt inside an open jacket barely differs from a pale backdrop: within each row of the
    // garment, whatever isn't quite backdrop is garment too (real gaps, e.g. beside a sleeve, stay open).
    const filled = { ...garment, data: Uint8Array.from(garment.data) };
    for (let y = 0; y < height; y += 1) {
      let first = -1;
      let last = -1;
      for (let x = 0; x < width; x += 1) {
        if (!garment.data[y * width + x]) continue;
        if (first < 0) first = x;
        last = x;
      }
      for (let x = first + 1; x < last; x += 1) {
        if (!filled.data[y * width + x] && toBg(x, y) > Math.max(2, bgThreshold * 0.2)) filled.data[y * width + x] = 1;
      }
    }
    garment = fillSmallHoles(smooth(filled), Math.round(width * height * 0.004));
  }
  if (maskArea(garment) < width * height * 0.03) throw new SegmentationError("The dress is too small or wasn't found");
  // The soft rim where the dress meets the backdrop: pixels part dress, part backdrop. Left out, they
  // keep the old colour as a thin outline round a recoloured dress. A rim pixel's colour lies on the
  // way from the backdrop's to the dress's, and backdrop is right beside it (where the dress meets the
  // mannequin, a mix of the two can look like a mix with the backdrop).
  const rimTolerance = Math.max(6, contrast * 0.25);
  const besideBackdrop = (x: number, y: number) => {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < width && yy < height && toBg(xx, yy) < bgThreshold) return true;
      }
    }
    return false;
  };
  const isRim = (x: number, y: number) => {
    if (!besideBackdrop(x, y)) return false;
    const i = at(x, y);
    const bg = [bgAt(x, y, 0), bgAt(x, y, 1), bgAt(x, y, 2)];
    const span = dress.map((d, k) => d - (bg[k] ?? 0));
    const along = span.reduce((n, d, k) => n + d * ((lab[i + k] ?? 0) - (bg[k] ?? 0)), 0) / Math.max(1e-6, span.reduce((n, d) => n + d * d, 0));
    if (along < 0.2 || along > 1.2) return false;
    return Math.hypot(...span.map((d, k) => (lab[i + k] ?? 0) - (bg[k] ?? 0) - d * along)) < rimTolerance;
  };
  // Only within the rows the garment already spans: its top and bottom (shoulders, hem) are measured.
  let topRow = height;
  let bottomRow = -1;
  for (let i = 0; i < garment.data.length; i += 1) {
    if (!garment.data[i]) continue;
    topRow = Math.min(topRow, Math.floor(i / width));
    bottomRow = Math.max(bottomRow, Math.floor(i / width));
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const grown = Uint8Array.from(garment.data);
    for (let y = Math.max(1, topRow); y <= Math.min(height - 2, bottomRow); y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const i = y * width + x;
        if (garment.data[i] || !(garment.data[i - 1] || garment.data[i + 1] || garment.data[i - width] || garment.data[i + width])) continue;
        if (isRim(x, y)) grown[i] = 1;
      }
    }
    garment = { ...garment, data: grown };
  }
  return garment;
}

/**
 * The garment from a segmentation model's matte, already scaled to the working size and cut at half
 * (lib/garment-photo/align.ts): the model tells garment from backdrop, whatever their colours (a light
 * blue band on a blue backdrop, which the colour rule above takes for backdrop). The same tidying as the
 * colour rule: the biggest piece, no hook or stand pole, small holes filled.
 */
export function garmentFromMatte(mask: Mask): Mask {
  const { width, height } = mask;
  const garment = fillSmallHoles(largestComponent(trimThinEnds(largestComponent(mask))), Math.round(width * height * 0.004));
  if (maskArea(garment) < width * height * 0.03) throw new SegmentationError("The garment is too small or wasn't found");
  return garment;
}

// ─── splitting into parts ────────────────────────────────────────────────────

type Run = { from: number; to: number };

function runs(mask: Mask, y: number): Run[] {
  const out: Run[] = [];
  let from = -1;
  for (let x = 0; x <= mask.width; x += 1) {
    const on = x < mask.width && mask.data[y * mask.width + x] === 1;
    if (on && from < 0) from = x;
    if (!on && from >= 0) {
      out.push({ from, to: x - 1 });
      from = -1;
    }
  }
  return out;
}

/** Morphological closing (dilate, then erode) with a square of radius `r`: fills nicks along the edge. */
function close(mask: Mask, r: number): Mask {
  const pass = (src: Mask, grow: boolean): Mask => {
    const { width, height } = src;
    const horizontal = emptyMask(width, height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let v = grow ? 0 : 1;
        for (let dx = -r; dx <= r; dx += 1) {
          const xx = Math.min(width - 1, Math.max(0, x + dx));
          const on = src.data[y * width + xx] ?? 0;
          v = grow ? Math.max(v, on) : Math.min(v, on);
        }
        horizontal.data[y * width + x] = v;
      }
    }
    const out = emptyMask(width, height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let v = grow ? 0 : 1;
        for (let dy = -r; dy <= r; dy += 1) {
          const yy = Math.min(height - 1, Math.max(0, y + dy));
          const on = horizontal.data[yy * width + x] ?? 0;
          v = grow ? Math.max(v, on) : Math.min(v, on);
        }
        out.data[y * width + x] = v;
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}

/**
 * Splits the dress into sleeves, bodice and skirt.
 * - The waist is the narrowest row of the body between 20% and 55% of the dress height.
 * - Each side of the body is followed upwards from the waist. Where its edge suddenly jumps outwards,
 *   a sleeve starts (a sleeve hem or the underarm); above that, the torso edge carries on straight up
 *   and whatever lies outside it is sleeve. Pieces separate from the body are sleeves too.
 * - Below the waist, pieces beside the skirt near the hips are hanging long sleeves.
 */
export function splitGarment(garment: Mask): GarmentParts {
  const { width, height } = garment;
  let shoulderY = -1;
  let hemY = -1;
  for (let y = 0; y < height; y += 1) {
    if (runs(garment, y).length > 0) {
      if (shoulderY < 0) shoulderY = y;
      hemY = y;
    }
  }
  if (shoulderY < 0) throw new SegmentationError("Empty dress mask");
  const dressHeight = hemY - shoulderY;

  // Centre line: middle of the dress's horizontal extent across its lower half.
  const centres: number[] = [];
  for (let y = shoulderY + Math.round(dressHeight * 0.5); y <= hemY; y += 2) {
    const r = runs(garment, y);
    const first = r[0];
    const last = r.at(-1);
    if (first && last) centres.push((first.from + last.to) / 2);
  }
  const centreX = Math.round(median(centres));

  /** The run that contains the centre line (the body, not separate sleeves). */
  const bodyRun = (y: number): Run | null => runs(garment, y).find((r) => r.from <= centreX && r.to >= centreX) ?? null;

  // The body's sides, followed up from the hips. The torso's side rises almost straight; where the edge
  // suddenly moves out faster than SLEEVE_SLOPE over a few rows, a sleeve starts (a cuff of a hanging
  // sleeve, a sleeve hem, the underarm), and the torso edge carries on from where it was. Above the
  // neckline (where the centre line is open) the last edges carry on too.
  const startY = shoulderY + Math.round(dressHeight * 0.62);
  const window = Math.max(4, Math.round(dressHeight * 0.02));
  /** Rows where a sleeve was found to start, per side. */
  const sleeveStart: number[] = [];
  const torsoEdge = (side: -1 | 1): Map<number, number> => {
    const edges = new Map<number, number>();
    const history: number[] = [];
    let frozen: number | null = null;
    for (let y = startY; y >= shoulderY; y -= 1) {
      const run = bodyRun(y);
      const edge = run ? (side < 0 ? run.from : run.to) : history.at(-1);
      if (edge === undefined) continue;
      history.push(edge);
      const below = history[history.length - 1 - window];
      if (frozen === null && below !== undefined && (edge - below) * side > SLEEVE_SLOPE * window + 1) {
        frozen = below; // the sleeve starts here: keep the torso edge where it was
        sleeveStart.push(y + window);
      }
      edges.set(y, frozen ?? edge);
    }
    return edges;
  };
  const left = torsoEdge(-1);
  const right = torsoEdge(1);

  // The waist: the narrowest torso row between 20% and 55% of the dress height (the lowest on a tie,
  // since estimated torso edges above a sleeve are constant).
  const waistFrom = shoulderY + Math.round(dressHeight * 0.2);
  const waistTo = shoulderY + Math.round(dressHeight * 0.55);
  let waistY = shoulderY + Math.round(dressHeight * 0.35);
  let narrowest = Number.POSITIVE_INFINITY;
  for (let y = waistTo; y >= waistFrom; y -= 1) {
    const l = left.get(y);
    const r = right.get(y);
    const w = l !== undefined && r !== undefined ? r - l : Number.POSITIVE_INFINITY;
    if (w < narrowest) {
      narrowest = w;
      waistY = y;
    }
  }
  // Long sleeves hanging over the waist (their cuffs low on the dress) hide it: estimate it a little
  // more than a shoulder width below the shoulders instead.
  if (sleeveStart.some((y) => y >= waistY - 2 && y > shoulderY + dressHeight * 0.4)) {
    const top = bodyRun(shoulderY + Math.round(dressHeight * 0.05));
    const shoulderWidth = top ? top.to - top.from : dressHeight * 0.2;
    waistY = Math.min(waistTo, Math.max(waistFrom, shoulderY + Math.round(shoulderWidth * 1.05)));
  }

  const sleeves = emptyMask(width, height);
  const bodice = emptyMask(width, height);
  const skirt = emptyMask(width, height);
  const hipLimit = waistY + (waistY - shoulderY) * 1.3;
  const continuesSleeve = (x: number, y: number) =>
    sleeves.data[(y - 1) * width + x] === 1 || (x > 0 && sleeves.data[(y - 1) * width + x - 1] === 1) || (x < width - 1 && sleeves.data[(y - 1) * width + x + 1] === 1);
  let sleeveBottomY: number | null = null;
  for (let y = shoulderY; y <= hemY; y += 1) {
    const body = bodyRun(y);
    for (const run of runs(garment, y)) {
      const isBody = body !== null && run.from === body.from && run.to === body.to;
      for (let x = run.from; x <= run.to; x += 1) {
        let part: Mask;
        if (y <= waistY) {
          const l = left.get(y) ?? centreX;
          const r = right.get(y) ?? centreX;
          part = x < l || x > r ? sleeves : bodice;
        } else {
          // Below the waist, sleeves hang outside the torso edges (touching the skirt or not), but only as
          // a continuation of a sleeve from the row above.
          const l = left.get(y);
          const r = right.get(y);
          const outside = !isBody || (l !== undefined && x < l) || (r !== undefined && x > r);
          part = outside && y < hipLimit && continuesSleeve(x, y) ? sleeves : skirt;
        }
        part.data[y * width + x] = 1;
        if (part === sleeves) sleeveBottomY = Math.max(sleeveBottomY ?? 0, y);
      }
    }
  }
  // Tiny slivers at the armhole aren't sleeves.
  if (maskArea(sleeves) < maskArea(garment) * 0.015) {
    for (let p = 0; p < sleeves.data.length; p += 1) {
      if (sleeves.data[p]) {
        bodice.data[p] = 1;
        sleeves.data[p] = 0;
      }
    }
    sleeveBottomY = null;
  }
  const shoulderRow = runs(garment, shoulderY + Math.round(dressHeight * 0.05));
  const shoulderWidth = Math.max(1, (shoulderRow.at(-1)?.to ?? centreX) - (shoulderRow[0]?.from ?? centreX));
  return { garment, sleeves, bodice, skirt, shoulderY, waistY, hemY, centreX, shoulderWidth, sleeveBottomY };
}

// ─── reading the style back from the shape ───────────────────────────────────

/** How fast (px per row) a side edge may move outwards and still be the torso, not a sleeve. */
const SLEEVE_SLOPE = 0.75;

/**
 * Skirt length as a multiple of the bodice length (hem−waist over waist−shoulders). Comparable between
 * pictures of the same dress, which is how AI style pictures are checked against the real photo.
 */
export function skirtRatio(parts: GarmentParts): number {
  return (parts.hemY - parts.waistY) / Math.max(1, parts.waistY - parts.shoulderY);
}

/** Sleeves read from the shape: long sleeves reach well below the waist. */
export function sleeveStyle(parts: GarmentParts): "sleeveless" | "short" | "long" {
  if (parts.sleeveBottomY === null) return "sleeveless";
  return parts.sleeveBottomY > parts.waistY + 0.25 * (parts.waistY - parts.shoulderY) ? "long" : "short";
}

/** How far the sleeves reach, in shoulder widths (0 when sleeveless). Shirts and panjabis. */
export function sleeveReach(parts: GarmentParts): number {
  return parts.sleeveBottomY === null ? 0 : (parts.sleeveBottomY - parts.shoulderY) / parts.shoulderWidth;
}

/** Shoulders-to-hem length in shoulder widths. Comparable between pictures of the same garment. */
export function lengthRatio(parts: GarmentParts): number {
  return (parts.hemY - parts.shoulderY) / parts.shoulderWidth;
}

/**
 * The garment's full width `fraction` of the way from shoulders to hem, in shoulder widths. Long sleeves
 * hanging beside a shirt or panjabi make it wide at mid-height (1.3 and more); short sleeves don't (≈ 0.9).
 */
export function widthAt(parts: GarmentParts, fraction: number): number {
  const { garment } = parts;
  const y = parts.shoulderY + Math.round((parts.hemY - parts.shoulderY) * fraction);
  let first = -1;
  let last = -1;
  for (let x = 0; x < garment.width; x += 1) {
    if (garment.data[y * garment.width + x]) {
      if (first < 0) first = x;
      last = x;
    }
  }
  return first < 0 ? 0 : (last - first) / parts.shoulderWidth;
}
