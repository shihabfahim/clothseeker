import { MirrorFrame } from "@/lib/vision/mirror/frame";
import { garmentFromPhoto, type MirrorGarment } from "@/lib/vision/mirror/garment-source";
import { VisionEngine } from "@/lib/vision/runtime/engine";

// LiveRender data, part 2 (browser side, bundled by inputs.ts): the live mirror's own code draws a garment
// on a still photo of a person, exactly as it would on a camera frame (MirrorFrame: the same models,
// fitting, cleaning, relighting). The photo is shown for a few frames, so smoothing and fitting settle.
// Exposes `renderPair` on window; returns PNG data URLs of the mirror's frame and the garment's coverage.

/** Frames shown per photo (at about 15 a second): enough for the smoothing and the fit to settle. */
const FRAMES = 8;
const FRAME_MS = 66;

type Rendered = { ok: true; frame: string; cover: string } | { ok: false; reason: string };

const enginePromise = VisionEngine.create(["body", "mask", "matte", "parts"]);
const garmentCache = new Map<string, Promise<MirrorGarment>>();

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("image didn't load"));
    image.src = url;
  });
}

async function renderPair(personUrl: string, garmentUrl: string): Promise<Rendered> {
  const engine = await enginePromise;
  let garment = garmentCache.get(garmentUrl);
  if (!garment) {
    garment = garmentFromPhoto(garmentUrl, async (picture) => (await engine.analyse(picture, picture.width, picture.height, { parts: { left: 0, top: 0, width: picture.width, height: picture.height } })).parts);
    garmentCache.set(garmentUrl, garment);
  }
  const fitted = await garment.catch(() => null);
  if (!fitted) return { ok: false, reason: "garment-not-found" };
  const image = await loadImage(personUrl);
  const bitmap = await createImageBitmap(image);
  const { width, height } = bitmap;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return { ok: false, reason: "no-canvas" };
  engine.resetTracking();
  const mirror = new MirrorFrame(fitted);
  let placed = false;
  for (let i = 0; i < FRAMES; i += 1) {
    // A still photo: the outline and hair are read on every frame.
    const parts = mirror.partsRegion(width, height) ?? undefined;
    const result = await engine.analyse(bitmap, width, height, { pose: true, mask: true, parts });
    placed = mirror.draw(context, bitmap, width, height, result, parts !== undefined, i * FRAME_MS).body !== null;
  }
  bitmap.close();
  if (!placed) return { ok: false, reason: "no-body" };
  // Where the garment covers, as a white-on-black picture of its alpha.
  const cover = document.createElement("canvas");
  cover.width = width;
  cover.height = height;
  const coverContext = cover.getContext("2d");
  if (!coverContext) return { ok: false, reason: "no-canvas" };
  coverContext.fillStyle = "#000";
  coverContext.fillRect(0, 0, width, height);
  coverContext.globalCompositeOperation = "destination-out";
  coverContext.drawImage(mirror.coverage, 0, 0);
  coverContext.globalCompositeOperation = "destination-over";
  coverContext.fillStyle = "#fff";
  coverContext.fillRect(0, 0, width, height);
  return { ok: true, frame: canvas.toDataURL("image/png"), cover: cover.toDataURL("image/png") };
}

Reflect.set(window, "renderPair", renderPair);
void enginePromise.then(() => Reflect.set(window, "mirrorReady", true));
