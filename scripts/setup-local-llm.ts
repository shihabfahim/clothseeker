import { mkdir, rm, writeFile } from "node:fs/promises";

import { loadEnvConfig } from "@next/env";

import { chooseLocalLlm, findLlamaServer, LOCAL_LLM_MODEL_IDS, LOCAL_LLM_MODELS, localLlmPaths, localLlmVerifiedRecord, type LocalLlmModelSetting } from "@/lib/ai/providers/local-llm-setup";
import { modelMemory, type ModelMemorySetting } from "@/lib/ai/providers/machine";

import { correct, download } from "./pinned-download";

// Sets up the local planner (PLANNER_PROVIDER=local, lib/ai/providers/planner-local.ts) on this machine:
// the model files from Hugging Face at a pinned commit, each checked against its SHA-256, in
// ~/.cache/clothseeker/local-llm (or LOCAL_LLM_DIR). Which model follows LOCAL_LLM_MODEL, as the worker
// picks it: by default Gemma 4 12B (about 6.9 GB) on a Mac with 16 GB or more, Qwen3.5-4B (about 3.4 GB)
// on an 8 GB one. Safe to run again: files that are already correct are kept. The program that runs the
// model is llama.cpp's llama-server: `brew install llama.cpp`.
//
//   pnpm llm:setup            the model this Mac uses
//   pnpm llm:setup qwen3.5-4b a particular one

function log(fields: Record<string, string | number | boolean>) {
  console.log(JSON.stringify({ msg: "llm.setup", ...fields }));
}

async function main() {
  loadEnvConfig(process.cwd());
  const wanted = process.argv[2] ?? process.env.LOCAL_LLM_MODEL ?? "auto";
  if (wanted !== "auto" && !LOCAL_LLM_MODEL_IDS.some((id) => id === wanted)) throw new Error(`Unknown model "${wanted}": use one of ${LOCAL_LLM_MODEL_IDS.join(", ")}`);
  const setting: LocalLlmModelSetting = LOCAL_LLM_MODEL_IDS.find((id) => id === wanted) ?? "auto";
  const memorySetting: ModelMemorySetting = (["tight", "roomy"] as const).find((m) => m === process.env.LOCAL_MODEL_MEMORY) ?? "auto";
  const id = chooseLocalLlm(setting, modelMemory(memorySetting));
  const { files } = LOCAL_LLM_MODELS[id];
  const paths = localLlmPaths(process.env.LOCAL_LLM_DIR || undefined, id);
  log({ model: LOCAL_LLM_MODELS[id].label });
  await mkdir(paths.root, { recursive: true });
  await rm(paths.verified, { force: true });

  for (const [file, to] of [
    [files.model, paths.model],
    [files.mmproj, paths.mmproj],
  ] as const) {
    if (await correct(to, file)) continue;
    log({ downloading: `${file.repo}/${file.file}`, bytes: file.bytes });
    await download(file, to, "lib/ai/providers/local-llm-setup.ts");
  }
  await writeFile(paths.verified, localLlmVerifiedRecord(id));

  const bin = findLlamaServer(process.env.LLAMA_SERVER_BIN || undefined);
  log({ ready: true, dir: paths.root, llamaServer: bin ?? "missing: run `brew install llama.cpp`" });
  if (!bin) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
