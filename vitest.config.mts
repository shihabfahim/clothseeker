import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const alias = { "@": fileURLToPath(new URL(".", import.meta.url)) };

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.ts"],
          // The garment-picture tests build whole pictures with sharp (front, parts, back): 1–2 s here,
          // and GitHub's CI machines are 2–3× slower, which passed the 5 s default (CI failed from
          // 2026-11-27 on one of them). Still short enough that a hung test fails.
          testTimeout: 15_000,
        },
      },
      {
        // Real Postgres (TEST_DATABASE_URL). Files run one at a time because they share one database.
        resolve: { alias },
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: ["tests/integration/global-setup.ts"],
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
