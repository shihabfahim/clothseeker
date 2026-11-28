import { createReadStream, existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { z } from "zod";

import { dataPath, garments, pairsFor, personSchema, readJson, statusSchema, writeJson } from "./store";

// LiveRender data, part 2: the live mirror's frame for every pair (person × garment), drawn by the shop's
// own mirror code in Chrome (mirror-page.ts, bundled here with esbuild), so the training inputs are
// exactly what customers see. Saves inputs/<pair>.png (the frame) and inputs/<pair>.cover.png (where
// the garment was drawn). Pairs where the mirror finds no body are noted in status.json. Resumable.
//
//   pnpm exec tsx ml/live-render/data/inputs.ts [limit]      (HEADED=1 shows the window)

const renderedSchema = z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), frame: z.string(), cover: z.string() }), z.object({ ok: z.literal(false), reason: z.string() })]);

const PAGE = `<!doctype html><meta charset="utf-8"><title>LiveRender inputs</title><script type="module" src="/mirror-page.js"></script>`;

const png = (dataUrl: string) => Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");

async function main(): Promise<void> {
  const limit = z.coerce.number().int().min(1).optional().parse(process.argv[2]);
  const people = await readJson("people.json", z.array(personSchema), []);
  const status = await readJson("status.json", statusSchema, {});
  const todo = pairsFor(people).filter((p) => !existsSync(dataPath("inputs", `${p.id}.png`)) && !status[p.id]?.input);
  const batch = limit ? todo.slice(0, limit) : todo;
  console.log(JSON.stringify({ msg: "inputs.start", pairs: batch.length, left: todo.length }));
  if (batch.length === 0) return;
  await mkdir(dataPath("inputs"), { recursive: true });

  const bundle = await build({
    entryPoints: [path.join(import.meta.dirname, "mirror-page.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    write: false,
    alias: { "@": process.cwd() },
    logLevel: "error",
  });
  const script = bundle.outputFiles[0]?.contents;
  if (!script) throw new Error("bundle failed");
  const photos = new Map(garments().map((g) => [g.slug, g.photo]));
  const publicDir = path.join(process.cwd(), "public");

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const send = (file: string, type: string) => {
      if (!existsSync(file)) return void response.writeHead(404).end();
      response.writeHead(200, { "Content-Type": type });
      createReadStream(file).pipe(response);
    };
    if (url.pathname === "/") return void response.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
    if (url.pathname === "/mirror-page.js") return void response.writeHead(200, { "Content-Type": "text/javascript" }).end(Buffer.from(script));
    const person = url.pathname.match(/^\/people\/(p\d{4})\.jpg$/);
    if (person?.[1]) return send(dataPath("people", `${person[1]}.jpg`), "image/jpeg");
    const garment = url.pathname.match(/^\/garments\/([a-z0-9-]+)\.jpg$/);
    const photo = garment?.[1] ? photos.get(garment[1]) : undefined;
    if (photo) return send(photo, "image/jpeg");
    // The on-device models and the runtime, as the shop serves them (pnpm vision:fetch).
    if (url.pathname.startsWith("/vision/") && !url.pathname.includes("..")) {
      const file = path.join(publicDir, url.pathname);
      return send(file, file.endsWith(".wasm") ? "application/wasm" : file.endsWith(".mjs") ? "text/javascript" : "application/octet-stream");
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server has no port");

  const browser = await chromium.launch({ channel: "chrome", headless: process.env.HEADED !== "1", args: ["--enable-unsafe-webgpu"] });
  let made = 0;
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.waitForFunction(() => Reflect.get(window, "mirrorReady") === true, null, { timeout: 120_000 });
    for (const pair of batch) {
      const started = Date.now();
      const raw: unknown = await page.evaluate(
        async ([personUrl, garmentUrl]) => {
          const render: unknown = Reflect.get(window, "renderPair");
          if (typeof render !== "function") throw new Error("renderPair missing");
          const value: unknown = await Reflect.apply(render, window, [personUrl, garmentUrl]);
          return value;
        },
        [`/people/${pair.person}.jpg`, `/garments/${pair.garment}.jpg`] as const,
      );
      const rendered = renderedSchema.parse(raw);
      if (rendered.ok) {
        await writeFile(dataPath("inputs", `${pair.id}.png`), png(rendered.frame));
        await writeFile(dataPath("inputs", `${pair.id}.cover.png`), png(rendered.cover));
        made += 1;
      } else {
        status[pair.id] = { ...status[pair.id], input: rendered.reason };
        await writeJson("status.json", status);
      }
      console.log(JSON.stringify({ msg: "inputs.pair", pair: pair.id, ok: rendered.ok, ...(rendered.ok ? {} : { reason: rendered.reason }), ms: Date.now() - started }));
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(JSON.stringify({ msg: "inputs.done", made }));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
