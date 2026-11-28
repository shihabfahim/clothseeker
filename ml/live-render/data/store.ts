import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { GARMENT_TYPES, type GarmentType } from "@/lib/catalog/garment-types";
import { SEED_PRODUCTS } from "@/prisma/seed-data";

// Where LiveRender's training data lives, and its manifests. Outside the repo (it's on iCloud, and the
// data is large and generated): ~/.cache/clothseeker/live-render/data, or LIVE_RENDER_DATA.
//
//   people/<id>.jpg           AI-generated people (people.ts)
//   people.json               who they are (audience, framing…), never a real person
//   pairs.json                which garment each person tries (pairs.ts)
//   inputs/<pair>.png         the live mirror's frame for that pair (inputs.ts)
//   inputs/<pair>.cover.png   where the mirror drew the garment (alpha)
//   targets/<pair>.png        the local try-on's realistic photo for that pair (targets.ts)
//   status.json               per pair: why an input or target couldn't be made

export const DATA_DIR = process.env.LIVE_RENDER_DATA || path.join(homedir(), ".cache", "clothseeker", "live-render", "data");

export const dataPath = (...parts: string[]) => path.join(DATA_DIR, ...parts);

export const AUDIENCES = ["women", "men"] as const;
export const FRAMINGS = ["full", "knees", "hips", "chest"] as const;

export const personSchema = z.object({
  id: z.string().regex(/^p\d{4}$/),
  audience: z.enum(AUDIENCES),
  framing: z.enum(FRAMINGS),
  /** The words that made it (no real person: every person is AI-generated). */
  prompt: z.string(),
  model: z.string(),
});
export type Person = z.infer<typeof personSchema>;

export const pairSchema = z.object({ id: z.string().regex(/^p\d{4}-[a-z0-9-]+$/), person: z.string(), garment: z.string() });
export type Pair = z.infer<typeof pairSchema>;

export const statusSchema = z.record(z.string(), z.object({ input: z.string().optional(), target: z.string().optional() }));

/** Reads a manifest, or `fallback` when it doesn't exist yet. */
export async function readJson<T>(name: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  const file = dataPath(name);
  if (!existsSync(file)) return fallback;
  return schema.parse(JSON.parse(await readFile(file, "utf8")));
}

/** Writes a manifest atomically, so a stopped run never leaves half a file. */
export async function writeJson(name: string, value: unknown): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const file = dataPath(name);
  await writeFile(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
}

/** The garments to learn: every catalogue item with a seed photo, by the audience it's made for. */
export function garments(): { slug: string; type: GarmentType; audience: (typeof AUDIENCES)[number]; photo: string }[] {
  return SEED_PRODUCTS.filter((p) => p.status !== "DRAFT").flatMap((p) => {
    const photo = path.join(process.cwd(), "prisma", "seed-photos", `${p.slug}.jpg`);
    if (!existsSync(photo)) return [];
    const type = p.garmentType ?? "dress";
    return [{ slug: p.slug, type, audience: GARMENT_TYPES[type].audience, photo }];
  });
}

/** A small deterministic random generator (mulberry32), so every run picks the same. */
export function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(random: () => number, items: readonly T[]): T => {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("nothing to pick from");
  return item;
};

/** How many garments each person tries. */
export const GARMENTS_PER_PERSON = 5;

/**
 * Which garments each person tries: GARMENTS_PER_PERSON of their audience's, taken in turn so every
 * garment gets about as many people. Deterministic, so every step agrees on the pairs and their ids.
 */
export function pairsFor(people: readonly Person[]): Pair[] {
  const all = garments();
  const next: Record<(typeof AUDIENCES)[number], number> = { women: 0, men: 0 };
  return people.flatMap((person) => {
    const theirs = all.filter((g) => g.audience === person.audience);
    const count = Math.min(GARMENTS_PER_PERSON, theirs.length);
    const start = next[person.audience];
    next[person.audience] = start + count;
    return Array.from({ length: count }, (_, i) => {
      const garment = theirs[(start + i) % theirs.length];
      if (!garment) throw new Error("no garment");
      return { id: `${person.id}-${garment.slug}`, person: person.id, garment: garment.slug };
    });
  });
}
