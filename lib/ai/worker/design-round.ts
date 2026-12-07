import { randomUUID } from "node:crypto";

import { ZodError } from "zod";

import { normalizeForRender } from "@/lib/design/normalize";
import { checkDesign, DesignError, type CheckedDesign } from "@/lib/design/service";
import { ImageValidationError, processImage } from "@/lib/media/process-image";
import { renderPreview, storageAssets } from "@/lib/renderer/render";
import { BUCKETS } from "@/lib/storage/buckets";
import { buildObjectKey } from "@/lib/storage/object-key";
import { parseDesignSpec, type DesignSpec } from "@/types/design-spec";

import { findBrandTerm } from "../brands";
import { normalizeInstruction } from "../hash";
import { knockOutWhite } from "../image-utils";
import { AiJobRejected, AiProviderError } from "../errors";
import { AI_LAYER_PREFIX, decorationInWords, parsePlan, planConstraints, summarizeSpec, variationToSpec, type PlannedOption } from "../plan";
import { designRoundPayloadSchema, storedOptionsSchema, type StoredOption } from "../rounds";
import { checkedWords } from "../summary";
import type { PlanSummary, ProviderImage } from "../types";

import { leaseWhere, LostLease, type ClaimedJob } from "./claim";
import type { AiWorkerDeps } from "./run";

// One AI design round, run by the worker:
//   brand-logo check → plan (4 variations) → fit each to the template → motif image → preview
//   → one transaction: AIRound + job SUCCEEDED.
// Every stored file is removed again if the round doesn't complete.

/** Preview width for option cards (smaller than the editor's 1200 px preview). */
export const OPTION_PREVIEW_WIDTH = 600;

export { knockOutWhite };

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new AiProviderError("job aborted", true, "TIMEOUT");
  }
}

/** Seed for an option's motif: stable for the same request, different per option. */
function motifSeed(seed: string, index: number): number {
  return Number.parseInt(seed.slice(index * 6, index * 6 + 8), 16) % 2_147_483_647;
}

async function loadAttachments(deps: AiWorkerDeps, keys: readonly string[]): Promise<ProviderImage[]> {
  const images: ProviderImage[] = [];
  for (const key of keys) {
    const data = await deps.storage.get(BUCKETS.designAssets, key);
    if (!data) {
      throw new AiJobRejected("INTERNAL");
    }
    images.push({ data, mimeType: "image/webp" });
  }
  return images;
}

/** The option a follow-up refers to ("like option 2 but darker"), if it still exists and parses. */
async function referenceSpec(deps: AiWorkerDeps, job: ClaimedJob, reference: { roundId: string; optionIndex: number } | null): Promise<DesignSpec | null> {
  if (!reference) {
    return null;
  }
  const round = await deps.db.aIRound.findFirst({ where: { id: reference.roundId, customerId: job.customerId }, select: { options: true } });
  const options = storedOptionsSchema.safeParse(round?.options);
  const option = options.success ? options.data[reference.optionIndex] : undefined;
  if (!option) {
    return null;
  }
  try {
    return parseDesignSpec(option.spec);
  } catch {
    return null;
  }
}

/** How many earlier ideas a "Generate again" round is shown, so it doesn't repeat them. */
export const ALREADY_SHOWN_MAX = 8;

/**
 * "Generate again" (generation > 0): the ideas already offered on this design for the same words, newest
 * first, in the planner's vocabulary. Without them the planner gets the same request each time and
 * answers with nearly the same designs.
 */
async function alreadyShown(deps: AiWorkerDeps, job: ClaimedJob, designId: string, instruction: string): Promise<PlanSummary[]> {
  const rounds = await deps.db.aIRound.findMany({
    where: { designId, customerId: job.customerId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { instruction: true, options: true },
  });
  const wanted = normalizeInstruction(instruction);
  const shown: PlanSummary[] = [];
  for (const round of rounds) {
    if (normalizeInstruction(round.instruction) !== wanted) continue;
    const options = storedOptionsSchema.safeParse(round.options);
    for (const option of options.success ? options.data : []) {
      try {
        shown.push(summarizeSpec(parseDesignSpec(option.spec)));
      } catch {
        // An option that no longer parses can't be repeated either.
      }
      if (shown.length >= ALREADY_SHOWN_MAX) return shown;
    }
  }
  return shown;
}

/** Added to a summary when the variation asked for a drawn motif that couldn't be made. */
export const MISSING_MOTIF_NOTE = "The picture for this idea couldn't be made right now; add a decoration under Personalise.";

export async function runDesignRound(deps: AiWorkerDeps, job: ClaimedJob, signal: AbortSignal): Promise<void> {
  const { db, storage, providers } = deps;
  const payload = designRoundPayloadSchema.safeParse(job.payload);
  if (!payload.success) {
    throw new AiJobRejected("INTERNAL");
  }
  const input = payload.data;

  // The template may have changed since the request was queued: revalidate against the live one.
  let checked: CheckedDesign;
  try {
    checked = await checkDesign(db, storage, job.customerId, input.baseSpec);
  } catch (error) {
    if (error instanceof DesignError) {
      throw new AiJobRejected("NOT_AVAILABLE");
    }
    throw error;
  }
  const { spec: current, context } = checked;
  const design = await db.design.findFirst({ where: { id: input.designId, customerId: job.customerId }, select: { id: true } });
  if (!context.template.aiEnabled || !design) {
    throw new AiJobRejected("NOT_AVAILABLE");
  }

  // 1. Brand logos: in the words (again, in case the brand list grew) and in the photos.
  const images = await loadAttachments(deps, input.attachmentKeys);
  if (findBrandTerm(input.instruction)) {
    throw new AiJobRejected("BRAND_LOGO");
  }
  if (images.length > 0) {
    const logo = await providers.planner.detectBrandLogos(images, signal);
    if (logo.detected) {
      await db.flaggedItem.create({
        data: {
          kind: "BRAND_LOGO",
          customerId: job.customerId,
          aiJobId: job.id,
          storageKey: input.attachmentKeys[0] ?? null,
          reason: `Brand logo detected in a photo attached to an AI design request${logo.label ? ` (${logo.label.slice(0, 60)})` : ""}.`,
        },
      });
      throw new AiJobRejected("BRAND_LOGO");
    }
  }
  throwIfAborted(signal);

  // 2. Plan. The answer is untrusted until parsePlan + variationToSpec have checked it. A follow-up
  // builds on the option it refers to (revalidated like the current design), in the current size.
  let reference: DesignSpec | null = null;
  const referenced = await referenceSpec(deps, job, input.reference);
  if (referenced) {
    try {
      reference = (await checkDesign(db, storage, job.customerId, { ...referenced, size: current.size })).spec;
    } catch (error) {
      if (!(error instanceof DesignError)) throw error;
    }
  }
  const base = reference ?? current;
  const constraints = planConstraints(context.template.config, context.template.productName);
  const raw = await providers.planner.planDesign(
    {
      instruction: input.instruction,
      images,
      constraints,
      current: summarizeSpec(current),
      reference: reference ? summarizeSpec(reference) : null,
      alreadyShown: input.generation > 0 ? await alreadyShown(deps, job, input.designId, input.instruction) : [],
      seed: input.seed,
    },
    signal,
  );
  let planned: PlannedOption[];
  try {
    planned = parsePlan(raw);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new AiProviderError("planner answer didn't match the plan schema", true, "INVALID_PLAN");
    }
    throw error;
  }

  // 3. Each variation → motif → template-valid spec → preview.
  const stored: string[] = [];
  const put = async (data: Buffer, contentType: string, extension: string) => {
    const key = buildObjectKey(BUCKETS.designAssets, { ownerId: job.customerId, category: "ai", extension });
    await storage.put(BUCKETS.designAssets, key, data, contentType);
    stored.push(key);
    return key;
  };
  const validation = {
    productId: context.template.productId,
    templateId: context.template.templateId,
    availableSizes: context.availableSizes,
    customerId: job.customerId,
    template: context.template.config,
  };

  try {
    const options: (Omit<StoredOption, "spec"> & { spec: DesignSpec })[] = [];
    const previewKeys: string[] = [];
    for (const [index, option] of planned.entries()) {
      throwIfAborted(signal);
      let motifKey: string | null = null;
      const motif = option.variation.motif;
      // A built-in decoration (asked for, or named in the motif's words) needs no picture.
      const builtIn = option.variation.decoration || (motif && decorationInWords(motif.prompt, context.template.config));
      if (motif && !builtIn && constraints.layersAllowed && !findBrandTerm(motif.prompt)) {
        let bytes: Buffer | null;
        try {
          bytes = await providers.image.generateMotif({ prompt: motif.prompt, color: motif.color, seed: motifSeed(input.seed, index) }, signal);
        } catch (error) {
          // A refused motif (e.g. an over-eager safety filter) costs the option its motif, not the
          // whole round. Transient failures (rate limits, outages, timeouts) still retry the job.
          if (error instanceof AiProviderError && !error.retryable) {
            deps.log?.("ai.motif_skipped", { jobId: job.id, option: index, code: error.code });
            bytes = null;
          } else {
            throw error;
          }
        }
        if (bytes) {
          let image = null;
          try {
            image = await processImage(await knockOutWhite(bytes), "aiMotif");
          } catch (error) {
            // An unusable picture (unreadable, nearly empty…) costs this option its motif only.
            if (!(error instanceof ImageValidationError) && !(error instanceof AiProviderError)) {
              throw error;
            }
            deps.log?.("ai.motif_skipped", { jobId: job.id, option: index, code: "UNUSABLE_IMAGE" });
          }
          if (image) {
            motifKey = await put(image.data, image.contentType, image.extension);
          }
        }
      }

      const spec = variationToSpec(base, option.variation, { ...validation, motifKey });
      if (!spec) {
        continue;
      }
      const usesMotif = motifKey !== null && spec.layers.some((l) => l.kind === "image" && l.image.assetKey === motifKey);
      const hasOrnament = spec.layers.some((l) => l.id === `${AI_LAYER_PREFIX}motif` || l.id === `${AI_LAYER_PREFIX}decoration`);
      // The planner's own words, unless they describe something this design doesn't have.
      const words = checkedWords(option, base, spec, context.template.config, motif?.prompt);
      const summary = motif && !hasOrnament && !option.variation.decoration ? `${words.summary} ${MISSING_MOTIF_NOTE}`.trim() : words.summary;
      // Show the side the variation's own AI items are on (a back print shows the back).
      const areaSide = (areaId: string) => context.template.config.placementAreas.find((a) => a.id === areaId)?.side;
      const aiSides = spec.layers.filter((l) => l.id.startsWith(AI_LAYER_PREFIX)).map((l) => areaSide(l.areaId));
      const side = aiSides.length > 0 && aiSides.every((s) => s === "back") ? "back" : "front";
      const preview = await renderPreview(normalizeForRender(spec, context.template.config), side, storageAssets(storage), OPTION_PREVIEW_WIDTH);
      previewKeys.push(await put(preview, "image/png", "png"));
      options.push({ title: words.title, summary, spec, motifKey: usesMotif ? motifKey : null });
    }
    if (options.length === 0) {
      throw new AiProviderError("no variation fitted the template", true, "INVALID_PLAN");
    }
    throwIfAborted(signal);

    // 4. Save the round and finish the job together, only while this worker still holds the lease.
    const roundId = randomUUID();
    const now = (deps.now ?? (() => new Date()))();
    await db.$transaction(async (tx) => {
      await tx.aIRound.create({
        data: {
          id: roundId,
          designId: design.id,
          customerId: job.customerId,
          instruction: input.instruction,
          attachmentKeys: input.attachmentKeys,
          optionKeys: previewKeys,
          options,
          inputHash: job.inputHash,
          generation: input.generation,
          jobId: job.id,
        },
      });
      const finished = await tx.aIJob.updateMany({
        where: leaseWhere(job, deps.workerId),
        data: { status: "SUCCEEDED", result: { roundId }, finishedAt: now, lockedAt: null, lockedBy: null, error: null, errorCode: null },
      });
      if (finished.count !== 1) {
        throw new LostLease();
      }
    });
    // Motifs of variations that were dropped or didn't keep their motif aren't referenced anywhere.
    const used = new Set(options.flatMap((o) => (o.motifKey ? [o.motifKey] : [])));
    const unused = stored.filter((key) => !previewKeys.includes(key) && !used.has(key));
    stored.length = 0;
    await storage.remove(BUCKETS.designAssets, unused).catch(() => undefined);
    deps.log?.("ai.round_saved", { jobId: job.id, roundId, options: options.length, attachments: images.length });
  } catch (error) {
    // Unused motifs from dropped variations are cleaned up with everything else on failure.
    await storage.remove(BUCKETS.designAssets, stored).catch(() => undefined);
    throw error;
  }
}
