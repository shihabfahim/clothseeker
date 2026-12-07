import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { modelMemory, modelProcessEnv } from "@/lib/ai/providers/machine";
import { LocalGarmentModel, MESH_RESOLUTION, ROOMY_MESH_RESOLUTION, type LocalModelJob } from "@/lib/ai/providers/model3d-local";
import { CatVtonProcess } from "@/lib/ai/providers/tryon-local";

const GiB = 1024 ** 3;

describe("model memory", () => {
  it("is roomy on a 16 GB Mac and tight on an 8 GB one, unless set", () => {
    expect(modelMemory("auto", 16 * GiB)).toBe("roomy");
    expect(modelMemory("auto", 15.9 * GiB)).toBe("roomy");
    expect(modelMemory("auto", 8 * GiB)).toBe("tight");
    expect(modelMemory("tight", 64 * GiB)).toBe("tight");
    expect(modelMemory("roomy", 8 * GiB)).toBe("roomy");
  });

  it("keeps the 8 GB settings for tight machines; roomy ones allow the GPU more", () => {
    expect(modelProcessEnv("tight")).toEqual({ CLOTHSEEKER_MODEL_MEMORY: "tight", PYTORCH_MPS_HIGH_WATERMARK_RATIO: "0.55", PYTORCH_MPS_LOW_WATERMARK_RATIO: "0.45" });
    const roomy = modelProcessEnv("roomy");
    expect(roomy.CLOTHSEEKER_MODEL_MEMORY).toBe("roomy");
    expect(Number(roomy.PYTORCH_MPS_HIGH_WATERMARK_RATIO)).toBeGreaterThan(Number(roomy.PYTORCH_MPS_LOW_WATERMARK_RATIO));
    expect(Number(roomy.PYTORCH_MPS_HIGH_WATERMARK_RATIO)).toBeLessThanOrEqual(1);
  });

  it("tells the try-on model process how much room it has (tight unless told)", async () => {
    const envs: Record<string, string>[] = [];
    const spawn = (_python: string, _args: string[], env: Record<string, string>) => {
      envs.push(env);
      throw new Error("not started in this test");
    };
    const job = { person: "/p", mask: "/m", garment: "/g", out: "/o", steps: 8, width: 384, height: 512, seed: 42, sampler: "lcm" as const, guidance: 2, guided: 1 };
    for (const memory of [undefined, "roomy"] as const) {
      await new CatVtonProcess({ python: "/py", weights: "/w", spawn, ...(memory ? { memory } : {}) }).run(job, AbortSignal.timeout(1000)).catch(() => undefined);
    }
    expect(envs.map((env) => env.CLOTHSEEKER_MODEL_MEMORY)).toEqual(["tight", "roomy"]);
  });

  it("asks the 3D model for the mesh grid it was given (192 unless told)", async () => {
    const jobs: LocalModelJob[] = [];
    const runner = { run: async (job: LocalModelJob) => void jobs.push(job), close: () => undefined };
    const picture = { data: await sharp({ create: { width: 8, height: 8, channels: 4, background: "#00000000" } }).png().toBuffer(), mimeType: "image/png" as const };
    for (const model of [new LocalGarmentModel(runner), new LocalGarmentModel(runner, ROOMY_MESH_RESOLUTION)]) {
      await model.buildModel(picture, AbortSignal.timeout(1000)).catch(() => undefined);
    }
    expect(jobs.map((job) => job.resolution)).toEqual([MESH_RESOLUTION, ROOMY_MESH_RESOLUTION]);
  });
});
