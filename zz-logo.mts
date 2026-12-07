import sharp from "sharp";
import env from "@next/env"; env.loadEnvConfig(process.cwd());
const { LlamaServerProcess } = await import("@/lib/ai/providers/llama-server");
const { LocalPlanner } = await import("@/lib/ai/providers/planner-local");
const { localLlmPaths } = await import("@/lib/ai/providers/local-llm-setup");
const base = "prisma/seed-photos/oxford-shirt.jpg";
const meta = await sharp(base).metadata();
const w = meta.width ?? 0, h = meta.height ?? 0;
const sw = (x: number, y: number, s: number) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 60 C 10 85, 40 85, 120 30 L 160 5 L 70 55 C 40 72, 15 72, 8 52 C 5 45, 8 38, 15 30 C 2 38, -4 50, 0 60 Z" fill="#111"/>`;
const marks: Record<string, string> = {
  swoosh_small: sw(w * 0.56, h * 0.27, w * 0.0009),
  swoosh_big: sw(w * 0.36, h * 0.3, w * 0.0018),
  zara: `<text x="${w*0.57}" y="${h*0.33}" font-size="${w*0.045}" font-family="Didot, Times" fill="#111">ZARA</text>`,
  flower: `<circle cx="${w*0.62}" cy="${h*0.3}" r="${w*0.012}" fill="#c33"/><circle cx="${w*0.62}" cy="${h*0.3}" r="${w*0.005}" fill="#fc3"/>`,
};
const id = process.argv[2] === "4b" ? "qwen3.5-4b" : "gemma-4-12b";
const p = localLlmPaths(undefined, id);
const server = new LlamaServerProcess({ bin: "/opt/homebrew/bin/llama-server", model: p.model, mmproj: p.mmproj, contextTokens: 8192 });
const planner = new LocalPlanner({ server });
for (const [name, svg] of Object.entries(marks)) {
  const data = await sharp(base).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${svg}</svg>`) }]).jpeg().toBuffer();
  if (id !== "qwen3.5-4b") await sharp(data).resize(500).toFile(`/private/tmp/claude-501/s/912678049982/scratchpad/logo-${name}.jpg`);
  const r = await planner.detectBrandLogos([{ data, mimeType: "image/jpeg" }], AbortSignal.timeout(120000));
  console.log(id, name, JSON.stringify(r));
}
server.close(); process.exit(0);
