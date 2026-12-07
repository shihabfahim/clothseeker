import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";

import { loadEnvConfig } from "@next/env";
import sharp from "sharp";
import { z } from "zod";

import { AUDIENCES, dataPath, FRAMINGS, personSchema, pick, readJson, seeded, writeJson, type Person } from "./store";

// LiveRender data, part 1: AI-generated people, as a webcam would see them in the live mirror (facing it,
// in their own everyday clothes, at home, in all sorts of light and framings). Nobody real: every person
// is made by FLUX.2 klein on Cloudflare Workers AI, within its free daily allowance. Resumable: it adds
// people until it has `count`, has added `max-new` this run, or the day's allowance is used up. The
// allowance is shared with the shop's own AI features, so collect.sh keeps each day's share small.
//
//   pnpm exec tsx ml/live-render/data/people.ts <count> [max-new]

const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const WIDTH = 768;
const HEIGHT = 1024;
/** Cloudflare's "daily free allocation used up" error code. */
const DAILY_ALLOWANCE_USED = 4006;

const LOOKS = ["Bangladeshi", "Bangladeshi", "Bangladeshi", "Indian", "Pakistani", "Sri Lankan", "East Asian", "Southeast Asian", "Black", "White", "Middle Eastern", "Latin American"];
const AGES = ["young adult", "twenty-something", "thirty-something", "forty-something", "fifty-something"];
const BUILDS = ["slim", "average", "athletic", "curvy", "broad", "plus-size"];
const CLOTHES = {
  women: [
    "a plain fitted t-shirt and jeans",
    "a plain long-sleeved top and leggings",
    "a simple cotton kurti and trousers",
    "a loose hoodie and joggers",
    "a casual button-up shirt and trousers",
    "a plain sleeveless top and a skirt",
    "a simple salwar kameez",
  ],
  men: ["a plain fitted t-shirt and jeans", "a polo shirt and chinos", "a loose hoodie and joggers", "a casual checked shirt and jeans", "a plain long-sleeved t-shirt and trousers", "a simple cotton kurta and trousers"],
} as const;
const COLOURS = ["white", "black", "grey", "navy blue", "maroon", "olive green", "mustard yellow", "sky blue", "beige", "pink", "red", "teal"];
const FRAMING_WORDS: Record<(typeof FRAMINGS)[number], string> = {
  full: "the whole body visible from head to feet, about three metres from the camera",
  knees: "visible from the head down to the knees, about two metres from the camera",
  hips: "visible from the head down to the hips, about one and a half metres from the camera",
  chest: "close to the camera, visible from the head down to the chest",
};
const POSES = [
  "arms relaxed at the sides",
  "arms relaxed, hands a little away from the body",
  "one hand on the hip",
  "arms slightly raised away from the body, palms forward",
  "standing slightly turned to one side, still facing the camera",
  "hands loosely together in front",
];
const ROOMS = ["a living room", "a bedroom with a wardrobe", "a plain painted wall at home", "a small office", "a hallway", "a shop's fitting area", "a bedroom with curtains"];
const LIGHT = ["soft daylight from a window", "warm indoor lamp light", "dim evening light", "bright overhead light", "mixed daylight and lamp light"];

function describe(index: number): Omit<Person, "id" | "model"> {
  const random = seeded(1000 + index);
  // About 3 women to 2 men: the shop has more women's garments to learn.
  const audience = random() < 0.6 ? AUDIENCES[0] : AUDIENCES[1];
  const framing = pick(random, ["full", "full", "knees", "knees", "hips", "hips", "chest"] as const);
  const person = audience === "women" ? "woman" : "man";
  const prompt = [
    `A realistic, unposed laptop webcam photo of a ${pick(random, AGES)} ${pick(random, LOOKS)} ${person} with a ${pick(random, BUILDS)} build, standing and facing the camera,`,
    `${FRAMING_WORDS[framing]}, ${pick(random, POSES)}.`,
    `They are wearing ${pick(random, CLOTHES[audience])}, the top in ${pick(random, COLOURS)}.`,
    `At home in ${pick(random, ROOMS)}, ${pick(random, LIGHT)}. Everyday ordinary person, natural skin, slight webcam softness and noise.`,
    "One person only, no text, no logo, no watermark.",
  ].join(" ");
  return { audience, framing, prompt };
}

const resultSchema = z.object({ result: z.object({ image: z.string().min(1) }) });
const errorSchema = z.object({ errors: z.array(z.object({ code: z.number() })) });

async function main(): Promise<void> {
  loadEnvConfig(process.cwd());
  const env = z.object({ CLOUDFLARE_ACCOUNT_ID: z.string().regex(/^[a-f0-9]{32}$/), CLOUDFLARE_API_TOKEN: z.string().min(20) }).parse(process.env);
  const count = z.coerce.number().int().min(1).max(5000).parse(process.argv[2]);
  const maxNew = z.coerce.number().int().min(1).default(count).parse(process.argv[3]);
  await mkdir(dataPath("people"), { recursive: true });
  const people = await readJson("people.json", z.array(personSchema), []);
  const have = new Set(people.map((p) => p.id));
  let refused = 0;
  const target = Math.min(count, people.length + maxNew);
  for (let index = 0; people.length < target && index < count * 2; index += 1) {
    const id = `p${String(index).padStart(4, "0")}`;
    if (have.has(id) || existsSync(dataPath("people", `${id}.refused`))) continue;
    const description = describe(index);
    const form = new FormData();
    form.append("prompt", description.prompt);
    form.append("width", String(WIDTH));
    form.append("height", String(HEIGHT));
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
      body: form,
    });
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 429 && errorSchema.safeParse(body).data?.errors.some((e) => e.code === DAILY_ALLOWANCE_USED)) {
      console.log(JSON.stringify({ msg: "people.allowance_used", people: people.length }));
      break;
    }
    const image = resultSchema.safeParse(body);
    if (!response.ok || !image.success) {
      // Refused by the safety filter (400) or another failure: skip this one for good, or retry later.
      if (response.status === 400) await writeFile(dataPath("people", `${id}.refused`), "");
      refused += 1;
      console.log(JSON.stringify({ msg: "people.failed", id, status: response.status }));
      if (refused > 20) break;
      continue;
    }
    const jpg = await sharp(Buffer.from(image.data.result.image, "base64")).jpeg({ quality: 90 }).toBuffer();
    await writeFile(dataPath("people", `${id}.jpg`), jpg);
    people.push({ id, model: MODEL, ...description });
    await writeJson("people.json", people);
    console.log(JSON.stringify({ msg: "people.made", id, audience: description.audience, framing: description.framing, total: people.length }));
  }
  console.log(JSON.stringify({ msg: "people.done", people: people.length }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.name : "error");
  process.exitCode = 1;
});
