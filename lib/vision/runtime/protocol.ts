import type { EngineModelId } from "./assets";
import type { VisionBackend, VisionRequest, VisionResult } from "./engine";

// Messages between the page (client.ts) and the vision worker (vision.worker.ts).

export type ToWorker =
  | { type: "init"; models: EngineModelId[] }
  | { type: "analyse"; id: number; frame: ImageBitmap; request: VisionRequest }
  | { type: "render"; id: number; frame: ImageBitmap; cover: ImageBitmap; previous: ImageBitmap };

export type FromWorker =
  | { type: "ready"; backend: VisionBackend; canRender: boolean }
  | { type: "failed"; message: string }
  | { type: "result"; id: number; result: VisionResult }
  | { type: "rendered"; id: number; output: Float32Array }
  | { type: "error"; id: number; message: string };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function isToWorker(value: unknown): value is ToWorker {
  if (!isObject(value)) return false;
  if (value.type === "init") return Array.isArray(value.models);
  const isBitmap = (v: unknown) => typeof ImageBitmap !== "undefined" && v instanceof ImageBitmap;
  if (value.type === "render") return typeof value.id === "number" && isBitmap(value.frame) && isBitmap(value.cover) && isBitmap(value.previous);
  return value.type === "analyse" && typeof value.id === "number" && isBitmap(value.frame) && isObject(value.request);
}

export function isFromWorker(value: unknown): value is FromWorker {
  if (!isObject(value)) return false;
  switch (value.type) {
    case "ready":
      return (value.backend === "webgpu" || value.backend === "wasm") && typeof value.canRender === "boolean";
    case "failed":
      return typeof value.message === "string";
    case "result":
      return typeof value.id === "number" && isObject(value.result);
    case "rendered":
      return typeof value.id === "number" && value.output instanceof Float32Array;
    case "error":
      return typeof value.id === "number" && typeof value.message === "string";
    default:
      return false;
  }
}
