import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { ModelMemory } from "./machine";
import type { LocalTryOnFile } from "./tryon-local-setup";

// What the local planner (PLANNER_PROVIDER=local, lib/ai/providers/planner-local.ts) needs on disk, shared
// by `pnpm llm:setup` (scripts/setup-local-llm.ts), which downloads and checks it, and the worker, which
// refuses to start without it. Kept outside the project folder (it sits on an iCloud-synced Desktop) in
// ~/.cache/clothseeker/local-llm unless LOCAL_LLM_DIR says so. The model runs in llama.cpp's
// `llama-server` (`brew install llama.cpp`), which the worker starts and stops itself.
//
// Two open vision-language models (Apache-2.0, 4-bit, text and photos; the second file of each is its
// picture encoder; GGUF files hold weights and settings only, no code). Which one runs follows the Mac's
// memory (LOCAL_LLM_MODEL=auto): Gemma 4 12B on a Mac with 16 GB or more, Qwen3.5-4B on an 8 GB one.
// Compared on the same design requests on the 16 GB M4 (2026-12-07, scripts/ai/eval-local-planner.ts):
// Gemma 4 12B carried out 63 of 64 options as asked, about 37 s a round; Qwen3.5-9B 47 of 64, about 30 s;
// Qwen3.5-4B 42 of 64, about 21 s (11 of 64 with the earlier instructions and grammar).

export const LOCAL_LLM_MODEL_IDS = ["qwen3.5-4b", "gemma-4-12b"] as const;
export type LocalLlmModelId = (typeof LOCAL_LLM_MODEL_IDS)[number];

type LocalLlmModel = {
  label: string;
  /** Folder under the model folder; the 4B, set up first, sits at its top. */
  folder: string | null;
  files: { model: LocalTryOnFile; mmproj: LocalTryOnFile };
};

export const LOCAL_LLM_MODELS: Record<LocalLlmModelId, LocalLlmModel> = {
  /** Qwen3.5-4B: the strongest that fits beside the local Supabase stack on an 8 GB Mac (about 3.4 GB). */
  "qwen3.5-4b": {
    label: "Qwen3.5-4B",
    folder: null,
    files: {
      model: {
        repo: "unsloth/Qwen3.5-4B-GGUF",
        revision: "e87f176479d0855a907a41277aca2f8ee7a09523",
        file: "Qwen3.5-4B-Q4_K_M.gguf",
        sha256: "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4",
        bytes: 2_740_937_888,
        licence: "Apache-2.0",
      },
      mmproj: {
        repo: "unsloth/Qwen3.5-4B-GGUF",
        revision: "e87f176479d0855a907a41277aca2f8ee7a09523",
        file: "mmproj-F16.gguf",
        sha256: "cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864",
        bytes: 672_423_616,
        licence: "Apache-2.0",
      },
    },
  },
  /**
   * Gemma 4 12B (Google, Apache-2.0), quantisation-aware 4-bit: for a Mac with 16 GB or more (about 6.9 GB
   * on disk, about 8 GB loaded, so it takes turns with the try-on and 3D models like the others).
   */
  "gemma-4-12b": {
    label: "Gemma 4 12B",
    folder: "gemma-4-12b",
    files: {
      model: {
        repo: "unsloth/gemma-4-12B-it-qat-GGUF",
        revision: "980b060c40a8539ac159e0501a3e0f66a6365af3",
        file: "gemma-4-12B-it-qat-UD-Q4_K_XL.gguf",
        sha256: "90fd44e29e0d7cffeb0fd00dc73cfdab9ed0b0e95306ecf7821ea634c940c370",
        bytes: 6_716_356_800,
        licence: "Apache-2.0",
      },
      mmproj: {
        repo: "unsloth/gemma-4-12B-it-qat-GGUF",
        revision: "980b060c40a8539ac159e0501a3e0f66a6365af3",
        file: "mmproj-F16.gguf",
        sha256: "ecc4e93128da8363b7dbf2193eab98cf1142353f52ceaa0c95c0872997aaadd3",
        bytes: 175_115_840,
        licence: "Apache-2.0",
      },
    },
  },
};

export type LocalLlmModelSetting = "auto" | LocalLlmModelId;

/** The planner model for this machine: the one asked for, or by room (lib/ai/providers/machine.ts). */
export function chooseLocalLlm(setting: LocalLlmModelSetting, memory: ModelMemory): LocalLlmModelId {
  if (setting !== "auto") return setting;
  return memory === "roomy" ? "gemma-4-12b" : "qwen3.5-4b";
}

export type LocalLlmPaths = { id: LocalLlmModelId; root: string; model: string; mmproj: string; verified: string };

export function localLlmPaths(dir: string | undefined, id: LocalLlmModelId = "qwen3.5-4b"): LocalLlmPaths {
  const { folder, files } = LOCAL_LLM_MODELS[id];
  const top = dir ?? path.join(homedir(), ".cache", "clothseeker", "local-llm");
  const root = folder ? path.join(top, folder) : top;
  return { id, root, model: path.join(root, files.model.file), mmproj: path.join(root, files.mmproj.file), verified: path.join(root, "verified.json") };
}

/** The setup's record of what it checked (hashes are checked once, by the setup; sizes on every start). */
export function localLlmVerifiedRecord(id: LocalLlmModelId = "qwen3.5-4b"): string {
  return JSON.stringify({ files: Object.values(LOCAL_LLM_MODELS[id].files).map((f) => f.sha256) });
}

/** Whether `pnpm llm:setup` finished for exactly these files. */
export function localLlmReady(paths: LocalLlmPaths): boolean {
  const { files } = LOCAL_LLM_MODELS[paths.id];
  try {
    if (readFileSync(paths.verified, "utf8") !== localLlmVerifiedRecord(paths.id)) return false;
    return statSync(paths.model).size === files.model.bytes && statSync(paths.mmproj).size === files.mmproj.bytes;
  } catch {
    return false;
  }
}

/** The `llama-server` program: the given path, or the first one on PATH. Null when there is none. */
export function findLlamaServer(configured: string | undefined, searchPath = process.env.PATH ?? ""): string | null {
  if (configured) return existsSync(configured) ? configured : null;
  for (const dir of searchPath.split(path.delimiter)) {
    const candidate = path.join(dir, "llama-server");
    if (dir && existsSync(candidate)) return candidate;
  }
  return null;
}
