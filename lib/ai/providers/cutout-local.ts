import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { InferenceSession } from "onnxruntime-node";
import sharp from "sharp";

import type { Matte } from "@/lib/garment-photo/segment";

import { AiProviderError } from "../errors";
import type { GarmentCutoutProvider } from "../types";
import type { LoadedModel, ModelSlot } from "./model-slot";

// Cutting a customer's own garment out of its photo with a segmentation model, on this machine
// (GARMENT_CUTOUT_PROVIDER=local). The colour rule in lib/garment-photo/segment.ts learns the garment's
// colours from its middle and the backdrop's from the photo's edges, so a garment band close to the
// backdrop's colour (a light blue hem on a blue backdrop) was cut away. A model trained to separate the
// main object from any background has no such blind spot.
//
// IS-Net "general use" (DIS, xuebinqin; Apache-2.0), the ONNX export rembg publishes on GitHub. Chosen on
// 2026-12-01 on the 8 GB Mac, in ONNX Runtime's native build (CPU): about 1.3 s and 1.4 GB a photo, sharp
// edges at 1024×1024. U²-Net (320×320) was faster (0.6 s) but softer; BiRefNet lite took 15 minutes and
// 12 GB (swapping); the WebAssembly runtime the browser models use runs out of memory at this size.
// Like any background remover it keeps a hanger or stand: the AI's garment box and the colour rule's tidying
// (no hook, no stand pole) remove them. Nothing leaves the machine.

export type LocalCutoutFile = { url: string; sha256: string; bytes: number; licence: string; file: string };

export const LOCAL_CUTOUT_FILE: LocalCutoutFile = {
  url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx",
  sha256: "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a",
  bytes: 178_648_008,
  licence: "Apache-2.0",
  file: "isnet-general-use.onnx",
};

/** The model's fixed input size. */
export const CUTOUT_SIZE = 1024;

export type LocalCutoutPaths = { root: string; model: string; verified: string };

export function localCutoutPaths(dir: string | undefined): LocalCutoutPaths {
  const root = dir ?? path.join(homedir(), ".cache", "clothseeker", "garment-cutout");
  return { root, model: path.join(root, LOCAL_CUTOUT_FILE.file), verified: path.join(root, "verified.json") };
}

/** The setup's record of what it checked (the hash is checked once, by `pnpm cutout:setup`; the size on every start). */
export function localCutoutVerifiedRecord(): string {
  return JSON.stringify({ files: [LOCAL_CUTOUT_FILE.sha256] });
}

export function localCutoutReady(paths: LocalCutoutPaths): boolean {
  try {
    return readFileSync(paths.verified, "utf8") === localCutoutVerifiedRecord() && statSync(paths.model).size === LOCAL_CUTOUT_FILE.bytes;
  } catch {
    return false;
  }
}

/** RGB pixels (size×size, interleaved) as the model's input: planar, each value 0–1 less 0.5. */
export function cutoutInput(rgb: Uint8Array, size: number): Float32Array {
  const plane = size * size;
  const input = new Float32Array(3 * plane);
  for (let p = 0; p < plane; p += 1) {
    for (let c = 0; c < 3; c += 1) {
      input[c * plane + p] = (rgb[p * 3 + c] ?? 0) / 255 - 0.5;
    }
  }
  return input;
}

/** The model's first output (how sure it is, 0–1, size×size) as a matte: 0–255 per pixel. */
export function matteFromScores(scores: Float32Array, size: number): Matte {
  const alpha = new Uint8Array(size * size);
  for (let p = 0; p < alpha.length; p += 1) {
    alpha[p] = Math.round(Math.min(1, Math.max(0, scores[p] ?? 0)) * 255);
  }
  return { width: size, height: size, alpha };
}

export class LocalGarmentCutout implements GarmentCutoutProvider, LoadedModel {
  readonly name = "isnet-general-use";
  private session: Promise<InferenceSession> | null = null;

  constructor(private readonly options: { model: string; slot?: ModelSlot }) {}

  async matte(image: Buffer, signal: AbortSignal): Promise<Matte> {
    if (signal.aborted) throw new AiProviderError("garment cut-out aborted", true, "TIMEOUT");
    // Its working memory (about 1.4 GB) doesn't fit beside the try-on or planner model on 8 GB.
    this.options.slot?.claim(this);
    // Loaded only here: the native runtime belongs to the worker, never to the app's bundles or tests.
    this.session ??= import("onnxruntime-node").then((ort) =>
      ort.InferenceSession.create(this.options.model, { executionProviders: ["cpu"], graphOptimizationLevel: "all", logSeverityLevel: 3 }),
    );
    let session: InferenceSession;
    try {
      session = await this.session;
    } catch (error) {
      this.session = null;
      throw new AiProviderError(`garment cut-out model couldn't load (${error instanceof Error ? error.name : "unknown"})`, false);
    }
    const rgb = await sharp(image).rotate().removeAlpha().resize(CUTOUT_SIZE, CUTOUT_SIZE, { fit: "fill" }).raw().toBuffer();
    const { Tensor } = await import("onnxruntime-node");
    const inputName = session.inputNames[0];
    // The first of its outputs is the finished mask (the others are intermediate sides).
    const outputName = session.outputNames[0];
    if (!inputName || !outputName) throw new AiProviderError("garment cut-out model has no input or output", false);
    const output = await session.run({ [inputName]: new Tensor("float32", cutoutInput(rgb, CUTOUT_SIZE), [1, 3, CUTOUT_SIZE, CUTOUT_SIZE]) });
    if (signal.aborted) throw new AiProviderError("garment cut-out aborted", true, "TIMEOUT");
    const scores = output[outputName]?.data;
    if (!(scores instanceof Float32Array) || scores.length !== CUTOUT_SIZE * CUTOUT_SIZE) {
      throw new AiProviderError("garment cut-out model gave an unexpected answer", false);
    }
    return matteFromScores(scores, CUTOUT_SIZE);
  }

  close(): void {
    const session = this.session;
    this.session = null;
    void session?.then((s) => s.release()).catch(() => undefined);
  }
}
