import { mkdir, rm, writeFile } from "node:fs/promises";

import { loadEnvConfig } from "@next/env";

import { LOCAL_CUTOUT_FILE, localCutoutPaths, localCutoutVerifiedRecord } from "@/lib/ai/providers/cutout-local";

import { correct, downloadFrom } from "./pinned-download";

// Sets up the garment cut-out model (GARMENT_CUTOUT_PROVIDER=local, lib/ai/providers/cutout-local.ts) on
// this machine: IS-Net general use (about 180 MB) from rembg's GitHub release, checked against its pinned
// SHA-256, in ~/.cache/clothseeker/garment-cutout (or LOCAL_CUTOUT_DIR). Safe to run again: a file that's
// already correct is kept.
//
//   pnpm cutout:setup

async function main() {
  loadEnvConfig(process.cwd());
  const paths = localCutoutPaths(process.env.LOCAL_CUTOUT_DIR || undefined);
  await mkdir(paths.root, { recursive: true });
  await rm(paths.verified, { force: true });
  if (!(await correct(paths.model, LOCAL_CUTOUT_FILE))) {
    console.log(JSON.stringify({ msg: "cutout.setup", downloading: LOCAL_CUTOUT_FILE.file, bytes: LOCAL_CUTOUT_FILE.bytes }));
    await downloadFrom(LOCAL_CUTOUT_FILE.url, LOCAL_CUTOUT_FILE.file, LOCAL_CUTOUT_FILE, paths.model, "lib/ai/providers/cutout-local.ts");
  }
  await writeFile(paths.verified, localCutoutVerifiedRecord());
  console.log(JSON.stringify({ msg: "cutout.setup", ready: true, dir: paths.root }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
