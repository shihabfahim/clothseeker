import { loadEnvConfig } from "@next/env";

import { startingSpec } from "@/lib/ai/match";
import { nearestColor, OPTIONS_PER_ROUND, parsePlan, planConstraints, summarizeSpec, variationToSpec, type PlanVariation } from "@/lib/ai/plan";
import { LlamaServerProcess } from "@/lib/ai/providers/llama-server";
import { chooseLocalLlm, findLlamaServer, LOCAL_LLM_MODEL_IDS, LOCAL_LLM_MODELS, localLlmPaths, localLlmReady } from "@/lib/ai/providers/local-llm-setup";
import { modelMemory } from "@/lib/ai/providers/machine";
import { LocalPlanner, type LocalPlannerStats } from "@/lib/ai/providers/planner-local";
import { wordsMatchDesign } from "@/lib/ai/summary";
import { createPrismaClient } from "@/lib/db/client";
import { parseEnv, serverEnvSchema } from "@/lib/env/schema";
import { Size } from "@/lib/generated/prisma/enums";
import { parseTemplateConfig } from "@/types/template";

// Measures how faithfully the local planner model carries out design requests: a fixed set of requests
// on seeded catalogue garments (a theme, a colour plus fabric, chest text, a fabric for an occasion, a
// colour plus a decoration, "only the colour", a flag, a pattern on one part), each answered `repeats`
// times, every option checked by plain rules (right colour? pattern on the right part? nothing extra?),
// plus whether its title and summary name something it doesn't contain (lib/ai/summary.ts). Use it before
// changing the model, the instructions (gemini.ts) or the answer grammar (json-schema.ts). Reads the
// seeded catalogue only; no customer data.
//
//   pnpm tsx scripts/ai/eval-local-planner.ts [qwen3.5-4b | gemma-4-12b] [repeats]
//
// Results on the 16 GB M4 (2026-12-07, 2 repeats, 4 options a round then, 64 options): Gemma 4 12B 63/64 at about
// 37 s a round; Qwen3.5-9B 47/64 at about 30 s; Qwen3.5-4B 42/64 at about 21 s (11/64 with the earlier instructions
// and grammar). Rounds have had OPTIONS_PER_ROUND (2) options since, so totals and times are about half.

type Garment = Awaited<ReturnType<typeof garment>>;
type Case = { id: string; slug: string; instruction: string; check: (g: Garment, v: PlanVariation) => string[] };

const db = createPrismaClient(parseEnv(serverEnvSchema, (loadEnvConfig(process.cwd()), process.env), "server").DATABASE_URL);

async function garment(slug: string) {
  const product = await db.product.findFirst({ where: { slug }, include: { template: true } });
  if (!product?.template) throw new Error(`Seed product "${slug}" with a template not found: run \`pnpm db:seed\``);
  const config = parseTemplateConfig(product.template.config);
  const spec = { ...startingSpec({ productId: product.id, templateId: product.template.id, version: product.template.version, config }, "M", "description", null), startedFrom: "shop" as const };
  const colors = config.allowedColors.map((c) => ({ name: c.name, hex: c.hex.toLowerCase() }));
  return {
    config,
    spec,
    context: { productId: product.id, templateId: product.template.id, availableSizes: Object.values(Size), customerId: "00000000-0000-4000-8000-000000000001", template: config, motifKey: null },
    constraints: planConstraints(config, product.name),
    current: summarizeSpec(spec),
    /** The allowed colour's name nearest to `hex`. */
    name: (hex: string | null | undefined) => (hex ? colors.find((c) => c.hex === nearestColor(hex, colors.map((x) => x.hex)))?.name : undefined),
  };
}

const bodyOf = (v: PlanVariation) => v.parts.find((p) => p.regionId === "body");
const extraItem = (v: PlanVariation) => (v.text || v.decoration || v.motif ? ["added an item"] : []);
const otherFabric = (g: Garment, v: PlanVariation) => (v.material && v.material !== g.config.materials.default ? ["changed fabric"] : []);

const CASES: Case[] = [
  {
    id: "argentina",
    slug: "linen-casual-shirt",
    instruction: "make it like a argentina themed shirt",
    check: (g, v) => {
      const errors: string[] = [];
      const body = g.name(bodyOf(v)?.color);
      const pattern = bodyOf(v)?.pattern;
      if (!["Sky Blue", "White"].includes(body ?? "")) errors.push(`body ${body}`);
      if (pattern && !["Sky Blue", "White"].includes(g.name(pattern.color) ?? "")) errors.push(`pattern colour ${g.name(pattern.color)}`);
      if (pattern && pattern.id !== "stripes") errors.push(`pattern ${pattern.id}`);
      // A theme is carried by colours and patterns; an item nobody asked for (a star standing in for the sun) is wrong.
      return [...errors, ...extraItem(v)];
    },
  },
  {
    id: "navy-linen",
    slug: "oxford-shirt",
    instruction: "Navy linen for summer",
    check: (g, v) => [...(g.name(bodyOf(v)?.color) === "Navy" ? [] : [`body ${g.name(bodyOf(v)?.color)}`]), ...(v.material === "linen" ? [] : [`material ${v.material}`]), ...extraItem(v)],
  },
  {
    id: "ak-chest",
    slug: "oxford-shirt",
    instruction: 'Add "AK" small on the chest',
    check: (g, v) => {
      const errors: string[] = [];
      const placement = v.text?.placement;
      if (v.text?.content.trim() !== "AK") errors.push(`text ${v.text?.content}`);
      if (placement?.size !== "small") errors.push(`size ${placement?.size}`);
      if (g.constraints.areas.find((a) => a.id === placement?.area)?.side !== "front") errors.push(`area ${placement?.area}`);
      if (placement?.down === "bottom") errors.push("at the bottom");
      if (v.parts.length > 0) errors.push("changed colours");
      return [...errors, ...otherFabric(g, v)];
    },
  },
  {
    id: "ivory-silk",
    slug: "cotton-panjabi",
    instruction: "Ivory silk for Eid",
    check: (g, v) => [...(/ivory|white/i.test(g.name(v.parts[0]?.color) ?? "") ? [] : [`colour ${g.name(v.parts[0]?.color)}`]), ...(v.material === "silk" ? [] : [`material ${v.material}`])],
  },
  {
    id: "wine-star",
    slug: "cotton-panjabi",
    instruction: "Wine with a gold star on the chest",
    check: (g, v) => {
      const errors: string[] = [];
      if (!/wine|maroon/i.test(g.name(v.parts[0]?.color) ?? "")) errors.push(`colour ${g.name(v.parts[0]?.color)}`);
      if (v.decoration?.id !== "star") errors.push(`decoration ${v.decoration?.id ?? (v.motif ? "motif" : "none")}`);
      if (!/gold|mustard|yellow|ivory|beige/i.test(g.name(v.decoration?.color) ?? "")) errors.push(`star ${g.name(v.decoration?.color)}`);
      if (v.decoration?.placement?.size === "large") errors.push("large star");
      if (v.decoration?.placement?.down === "bottom") errors.push("star at the bottom");
      return errors;
    },
  },
  {
    id: "black-only",
    slug: "linen-casual-shirt",
    instruction: "only change the colour to black, nothing else",
    check: (g, v) => {
      const style = Object.entries(v.styleOptions ?? {}).some(([group, option]) => option && Object.entries(g.current.styleOptions).find(([k]) => k === group)?.[1] !== option);
      return [...(g.name(bodyOf(v)?.color) === "Black" ? [] : [`body ${g.name(bodyOf(v)?.color)}`]), ...extraItem(v), ...otherFabric(g, v), ...(style ? ["changed style"] : [])];
    },
  },
  {
    id: "bangladesh",
    slug: "cotton-panjabi",
    instruction: "bangladesh flag themed panjabi for victory day",
    check: (g, v) => {
      const names = [...v.parts.flatMap((p) => [g.name(p.color), g.name(p.pattern?.color)]), g.name(v.decoration?.color), g.name(v.motif?.color)].join(" ");
      return [...(/green/i.test(names) ? [] : [`no green (${names})`]), ...(/red|wine|maroon/i.test(names) ? [] : [`no red (${names})`]), ...extraItem(v)];
    },
  },
  {
    id: "florals-skirt",
    slug: "linen-wrap-dress",
    instruction: "Pastel florals on the skirt",
    check: (_g, v) => {
      const skirt = v.parts.find((p) => p.regionId === "skirt");
      const others = v.parts.filter((p) => p.regionId !== "skirt").map((p) => p.regionId);
      return [...(!skirt ? ["skirt untouched"] : skirt.pattern?.id === "floral" ? [] : [`skirt pattern ${skirt.pattern?.id}`]), ...(others.length > 0 ? [`also changed ${others.join(",")}`] : [])];
    },
  },
];

async function main() {
  const wanted = LOCAL_LLM_MODEL_IDS.find((id) => id === process.argv[2]) ?? "auto";
  const repeats = Math.max(1, Number(process.argv[wanted === "auto" ? 2 : 3] ?? 2) || 2);
  const paths = localLlmPaths(process.env.LOCAL_LLM_DIR || undefined, chooseLocalLlm(wanted, modelMemory()));
  const bin = findLlamaServer(process.env.LLAMA_SERVER_BIN || undefined);
  if (!localLlmReady(paths) || !bin) throw new Error(`Run \`brew install llama.cpp\` and \`pnpm llm:setup ${paths.id}\` first`);
  const label = LOCAL_LLM_MODELS[paths.id].label;

  const stats: LocalPlannerStats[] = [];
  const server = new LlamaServerProcess({ bin, model: paths.model, mmproj: paths.mmproj, contextTokens: Number(process.env.LOCAL_LLM_CONTEXT ?? 8192), loadTimeoutMs: 300_000 });
  const planner = new LocalPlanner({ server, onStats: (s) => stats.push(s) });
  let passed = 0;
  let total = 0;
  let untrue = 0;
  const started = Date.now();
  try {
    for (let round = 0; round < repeats; round += 1) {
      for (const c of CASES.filter((x) => !process.env.EVAL_CASES || process.env.EVAL_CASES.split(",").includes(x.id))) {
        const g = await garment(c.slug);
        const roundStarted = Date.now();
        total += OPTIONS_PER_ROUND;
        try {
          const raw = await planner.planDesign({ instruction: c.instruction, images: [], constraints: g.constraints, current: g.current, reference: null, alreadyShown: [], seed: `${round}` }, AbortSignal.timeout(400_000));
          if (process.env.EVAL_SHOW) console.log(JSON.stringify(raw));
          const results = parsePlan(raw).map((option) => {
            const spec = variationToSpec(g.spec, option.variation, g.context);
            if (!spec || !wordsMatchDesign(`${option.title}. ${option.summary}`, spec, g.config, option.variation.motif?.prompt)) untrue += 1;
            return [...c.check(g, option.variation), ...(spec ? [] : ["not valid"])];
          });
          const ok = results.filter((errors) => errors.length === 0).length;
          passed += ok;
          console.log(`${c.id} #${round + 1}: ${ok}/${OPTIONS_PER_ROUND} in ${((Date.now() - roundStarted) / 1000).toFixed(1)} s  ${results.map((e) => e.join("|") || "ok").join(" ; ")}`);
        } catch (error) {
          console.log(`${c.id} #${round + 1}: failed (${error instanceof Error ? `${error.name}: ${error.message}` : "error"})`);
        }
      }
    }
  } finally {
    server.close();
    await db.$disconnect();
  }
  const average = (key: keyof LocalPlannerStats) => (stats.reduce((sum, s) => sum + s[key], 0) / Math.max(1, stats.length)).toFixed(1);
  console.log(
    `${label}: ${passed}/${total} options as asked; ${untrue} with words naming something they don't contain; ${((Date.now() - started) / 1000 / (total / OPTIONS_PER_ROUND)).toFixed(1)} s a round; ` +
      `${average("outputTokens")} tokens written at ${average("outputPerSecond")}/s, ${average("promptTokens")} read at ${average("promptPerSecond")}/s`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
