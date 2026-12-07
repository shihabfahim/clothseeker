import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import { loadEnvConfig } from "@next/env";
import sharp from "sharp";
import { z } from "zod";

import { AiJobRejected } from "@/lib/ai/errors";
import { prepareGarment } from "@/lib/ai/image-utils";
import { ModelSlot } from "@/lib/ai/providers/model-slot";
import { CatVtonProcess, LocalTryOn } from "@/lib/ai/providers/tryon-local";
import { localTryOnPaths, localTryOnReady } from "@/lib/ai/providers/tryon-local-setup";
import { GARMENT_TYPES } from "@/lib/catalog/garment-types";
import { parseEnv, workerEnvSchema } from "@/lib/env/schema";
import { cutOutGarment } from "@/lib/garment-photo/align";
import { SegmentationError } from "@/lib/garment-photo/segment";
import { NodeVision } from "@/lib/vision/runtime/node-vision";

import { dataPath, garments, pairsFor, personSchema, readJson, statusSchema, writeJson } from "./store";

// LiveRender data, part 3: the teacher's answer for every pair whose mirror frame was made: the shop's own
// local try-on (CatVTON on this machine, with the worker's body mask and crop; lib/ai/providers/tryon-local.ts)
// puts the garment on the same photo, realistically. About 50 s a pair on the 8 GB Mac mini; the
// model takes most of its memory, so run it alone (not with the local worker's try-on or planner).
// Saves targets/<pair>.png; refusals go to status.json. Resumable.
//
//   pnpm exec tsx ml/live-render/data/targets.ts [limit]

async function main(): Promise<void> {
  loadEnvConfig(process.cwd());
  const env = parseEnv(workerEnvSchema, process.env, "worker");
  const limit = z.coerce.number().int().min(1).optional().parse(process.argv[2]);
  const paths = localTryOnPaths(env.LOCAL_TRYON_DIR);
  if (!localTryOnReady(paths)) throw new Error("The local try-on isn't set up: run `pnpm tryon:setup`");

  const people = await readJson("people.json", z.array(personSchema), []);
  const status = await readJson("status.json", statusSchema, {});
  const todo = pairsFor(people).filter((p) => existsSync(dataPath("inputs", `${p.id}.png`)) && !existsSync(dataPath("targets", `${p.id}.png`)) && !status[p.id]?.target);
  const batch = limit ? todo.slice(0, limit) : todo;
  console.log(JSON.stringify({ msg: "targets.start", pairs: batch.length, left: todo.length }));
  if (batch.length === 0) return;
  await mkdir(dataPath("targets"), { recursive: true });

  const tryOn = new LocalTryOn({
    runner: new CatVtonProcess({ python: paths.python, weights: paths.weights, slot: new ModelSlot() }),
    body: new NodeVision(),
    steps: env.LOCAL_TRYON_STEPS,
    width: env.LOCAL_TRYON_WIDTH,
    sampler: env.LOCAL_TRYON_SAMPLER,
    guided: env.LOCAL_TRYON_GUIDED,
  });
  // The garment as the worker gives it to the try-on: cut out of its catalogue photo, on white (lib/ai/worker/try-on.ts).
  const pictures = new Map<string, Promise<Buffer>>();
  const garmentPicture = (photo: string) => {
    let picture = pictures.get(photo);
    if (!picture) {
      picture = readFile(photo).then(async (image) => {
        try {
          return await prepareGarment(await cutOutGarment(image));
        } catch (error) {
          if (!(error instanceof SegmentationError)) throw error;
          return prepareGarment(image);
        }
      });
      pictures.set(photo, picture);
    }
    return picture;
  };
  const byslug = new Map(garments().map((g) => [g.slug, g]));
  let made = 0;
  try {
    for (const pair of batch) {
      const garment = byslug.get(pair.garment);
      if (!garment) continue;
      const started = Date.now();
      const info = GARMENT_TYPES[garment.type];
      const person = await readFile(dataPath("people", `${pair.person}.jpg`));
      try {
        const result = await tryOn.tryOn(
          { person: { data: person, mimeType: "image/jpeg" }, garment: { data: await garmentPicture(garment.photo), mimeType: "image/png" }, category: info.tryOnCategory, reach: info.tryOnReach },
          AbortSignal.timeout(10 * 60_000),
        );
        await writeFile(dataPath("targets", `${pair.id}.png`), await sharp(result).png().toBuffer());
        made += 1;
        console.log(JSON.stringify({ msg: "targets.pair", pair: pair.id, ok: true, ms: Date.now() - started }));
      } catch (error) {
        if (!(error instanceof AiJobRejected)) throw error;
        status[pair.id] = { ...status[pair.id], target: error.code };
        await writeJson("status.json", status);
        console.log(JSON.stringify({ msg: "targets.pair", pair: pair.id, ok: false, code: error.code }));
      }
    }
  } finally {
    tryOn.close();
  }
  console.log(JSON.stringify({ msg: "targets.done", made }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
