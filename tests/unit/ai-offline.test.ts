import { describe, expect, it } from "vitest";

import { OFFLINE_GRACE_MS, OfflineWatch } from "@/lib/ai/offline";

describe("OfflineWatch", () => {
  const queued = { position: "queued" as const, workerOnline: false };

  it("gives up once a queued job has had no worker for the grace period in a row", () => {
    const watch = new OfflineWatch();
    expect(watch.update(queued, 0)).toBe(false);
    expect(watch.update(queued, OFFLINE_GRACE_MS - 1)).toBe(false);
    expect(watch.update(queued, OFFLINE_GRACE_MS)).toBe(true);
  });

  it("starts counting again whenever a worker is seen or the job runs", () => {
    const watch = new OfflineWatch();
    watch.update(queued, 0);
    expect(watch.update({ position: "queued", workerOnline: true }, OFFLINE_GRACE_MS - 1)).toBe(false);
    expect(watch.update(queued, OFFLINE_GRACE_MS)).toBe(false);
    expect(watch.update({ position: "running", workerOnline: true }, OFFLINE_GRACE_MS * 2)).toBe(false);
    expect(watch.update(queued, OFFLINE_GRACE_MS * 2 + 1)).toBe(false);
    expect(watch.update(queued, OFFLINE_GRACE_MS * 3 + 1)).toBe(true);
  });

  it("never gives up on a queued job while a worker is online", () => {
    const watch = new OfflineWatch();
    for (let t = 0; t <= OFFLINE_GRACE_MS * 10; t += 1_000) {
      expect(watch.update({ position: "queued", workerOnline: true }, t)).toBe(false);
    }
  });
});
