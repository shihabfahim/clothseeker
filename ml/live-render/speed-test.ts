import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { chromium } from "@playwright/test";
import { z } from "zod";

import { modelPath, VISION_MODELS } from "@/lib/vision/runtime/assets";

// LiveRender step 1: how fast each untrained LiveRender variant (export_speed_models.py) runs in Chrome
// on this machine, with WebGPU and with WebAssembly (the fallback without a GPU), next to the live
// mirror's own per-frame models. Same pinned ONNX Runtime Web as the shop. Times include uploading the
// input and reading the output back, as the mirror would. See ml/live-render/README.md.
//
//   pnpm exec tsx ml/live-render/speed-test.ts <dir with models.json>   (HEADED=1 shows the window,
//   WEBGPU_ONLY=1 skips the WebAssembly timings)

const RUNS = 30;
const WARMUP = 5;

const listingSchema = z.array(z.object({ file: z.string().regex(/^[\w.-]+\.onnx$/), w: z.number().int(), h: z.number().int(), params: z.number().int() }));
const resultSchema = z.array(z.object({ name: z.string(), backend: z.string(), ms: z.number().nullable(), error: z.string().optional() }));

type Job = { name: string; url: string; input: string; dims: number[] };

const PAGE = `<!doctype html><meta charset="utf-8"><title>LiveRender speed</title>
<script type="module">
import * as ort from "/ort/ort.webgpu.bundle.min.mjs";
ort.env.wasm.wasmPaths = "/ort/";
ort.env.wasm.numThreads = 1;
window.runBench = async (jobs, runs, warmup) => {
  const out = [];
  const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
  for (const backend of adapter ? (window.WEBGPU_ONLY ? ["webgpu"] : ["webgpu", "wasm"]) : ["wasm"]) {
    for (const job of jobs) {
      try {
        const session = await ort.InferenceSession.create(job.url, { executionProviders: [backend], graphOptimizationLevel: "all" });
        const size = job.dims.reduce((a, b) => a * b, 1);
        const data = new Float32Array(size).map(() => Math.random());
        const times = [];
        for (let i = 0; i < warmup + runs; i += 1) {
          const t = performance.now();
          const result = await session.run({ [job.input]: new ort.Tensor("float32", data, job.dims) });
          for (const tensor of Object.values(result)) await tensor.getData();
          if (i >= warmup) times.push(performance.now() - t);
        }
        await session.release();
        times.sort((a, b) => a - b);
        out.push({ name: job.name, backend, ms: Math.round(times[Math.floor(times.length / 2)] * 10) / 10 });
      } catch (error) {
        out.push({ name: job.name, backend, ms: null, error: String(error).slice(0, 160) });
      }
    }
  }
  return JSON.stringify({ gpu: adapter ? "yes" : "no", out });
};
window.ready = true;
</script>`;

async function main(): Promise<void> {
  const dir = process.argv[2];
  if (!dir || !existsSync(path.join(dir, "models.json"))) throw new Error("Usage: speed-test.ts <dir with models.json>");
  const listing = listingSchema.parse(JSON.parse(readFileSync(path.join(dir, "models.json"), "utf8")));
  const ortDir = path.join(process.cwd(), "node_modules", "onnxruntime-web", "dist");
  const publicDir = path.join(process.cwd(), "public");

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const file =
      url.pathname === "/"
        ? null
        : url.pathname.startsWith("/ort/")
          ? path.join(ortDir, path.basename(url.pathname))
          : url.pathname.startsWith("/models/")
            ? path.join(dir, path.basename(url.pathname))
            : url.pathname.startsWith("/vision/")
              ? path.join(publicDir, "vision", "models", path.basename(url.pathname))
              : undefined;
    if (file === null) {
      response.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
      return;
    }
    if (!file || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    const type = file.endsWith(".mjs") ? "text/javascript" : file.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
    response.writeHead(200, { "Content-Type": type });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server has no port");
  const { port } = address;

  // The mirror already runs these on every frame (the outline on every 2nd): the budget LiveRender shares.
  const jobs: Job[] = [
    { name: "mirror body (RTMPose-s 192×256)", url: `/vision/${path.basename(modelPath(VISION_MODELS.body))}`, input: "input", dims: [1, 3, 256, 192] },
    { name: "mirror outline (MODNet 384×224)", url: `/vision/${path.basename(modelPath(VISION_MODELS.matte))}`, input: "input", dims: [1, 3, 224, 384] },
    ...listing.map((m) => ({ name: `${m.file.replace(".onnx", "")} (${(m.params / 1e6).toFixed(2)}M)`, url: `/models/${m.file}`, input: "input", dims: [1, 7, m.h, m.w] })),
  ];

  const browser = await chromium.launch({ channel: "chrome", headless: process.env.HEADED !== "1", args: ["--enable-unsafe-webgpu"] });
  try {
    const page = await browser.newPage();
    if (process.env.WEBGPU_ONLY === "1") await page.addInitScript(() => Reflect.set(window, "WEBGPU_ONLY", true));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => Reflect.get(window, "ready") === true);
    const raw: unknown = await page.evaluate(
      async ([list, runs, warmup]) => {
        const run: unknown = Reflect.get(window, "runBench");
        if (typeof run !== "function") throw new Error("bench missing");
        const value: unknown = await Reflect.apply(run, window, [list, runs, warmup]);
        return value;
      },
      [jobs, RUNS, WARMUP] as const,
    );
    const parsed = z.object({ gpu: z.string(), out: resultSchema }).parse(JSON.parse(String(raw)));
    console.log(`WebGPU adapter: ${parsed.gpu}; median of ${RUNS} runs after ${WARMUP} warm-ups, ms (upload + run + read back)`);
    for (const r of parsed.out) console.log(`${r.backend.padEnd(7)} ${r.name.padEnd(44)} ${r.ms === null ? `failed: ${r.error ?? ""}` : `${r.ms} ms`}`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
