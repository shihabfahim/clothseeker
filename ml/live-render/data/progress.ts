import { existsSync } from "node:fs";

import { z } from "zod";

import { dataPath, pairsFor, personSchema, readJson, statusSchema } from "./store";

// How far LiveRender's training data is. Exits 0 when every pair of `count` people is done (made or
// skipped with a reason), 1 otherwise; collect.sh uses that to stop.
//
//   pnpm exec tsx ml/live-render/data/progress.ts [count]

async function main(): Promise<number> {
  const count = z.coerce.number().int().min(1).optional().parse(process.argv[2]);
  const people = await readJson("people.json", z.array(personSchema), []);
  const status = await readJson("status.json", statusSchema, {});
  const pairs = pairsFor(people);
  const inputs = pairs.filter((p) => existsSync(dataPath("inputs", `${p.id}.png`))).length;
  const noInput = pairs.filter((p) => status[p.id]?.input).length;
  const targets = pairs.filter((p) => existsSync(dataPath("targets", `${p.id}.png`))).length;
  const noTarget = pairs.filter((p) => status[p.id]?.target).length;
  console.log(JSON.stringify({ msg: "progress", people: people.length, pairs: pairs.length, inputs, noInput, targets, noTarget }));
  const allPeople = count === undefined || people.length >= count;
  return allPeople && inputs + noInput === pairs.length && targets + noTarget === inputs ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exitCode = 2;
  },
);
