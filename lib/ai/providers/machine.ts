import { totalmem } from "node:os";

// How much room the worker's machine has for the big local models (try-on, 3D). Their settings were first
// tuned to squeeze into an 8 GB Mac ("tight"): attention one head at a time, parts of the work on the CPU.
// A Mac with 16 GB or more ("roomy") runs them whole on its GPU, which is faster and gives the same
// pictures. Either way only one big model is loaded at a time (ModelSlot): at its peak the try-on takes
// about 8 GB and the 3D model about 6 GB (measured on a 16 GB M4, GPU memory included), so two would
// push even a 16 GB Mac into swap.

export type ModelMemory = "tight" | "roomy";
export type ModelMemorySetting = "auto" | ModelMemory;

/** 16 GB Macs report a little under 16 GiB; 8 GB ones about 8. */
const ROOMY_BYTES = 15 * 1024 ** 3;

export function modelMemory(setting: ModelMemorySetting = "auto", totalBytes: number = totalmem()): ModelMemory {
  if (setting !== "auto") return setting;
  return totalBytes >= ROOMY_BYTES ? "roomy" : "tight";
}

/**
 * What a model's Python process is told: how much room it has (the model scripts read
 * CLOTHSEEKER_MODEL_MEMORY) and what it may hold of the Mac's GPU memory (PyTorch's MPS watermarks, as
 * shares of what the system recommends).
 */
export function modelProcessEnv(memory: ModelMemory): Record<string, string> {
  return memory === "roomy"
    ? { CLOTHSEEKER_MODEL_MEMORY: "roomy", PYTORCH_MPS_HIGH_WATERMARK_RATIO: "0.8", PYTORCH_MPS_LOW_WATERMARK_RATIO: "0.7" }
    : { CLOTHSEEKER_MODEL_MEMORY: "tight", PYTORCH_MPS_HIGH_WATERMARK_RATIO: "0.55", PYTORCH_MPS_LOW_WATERMARK_RATIO: "0.45" };
}
