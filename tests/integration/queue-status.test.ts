import { describe, expect, it } from "vitest";

import { isWorkerOnline, pendingJob, WORKER_OFFLINE_AFTER_MS } from "@/lib/ai/queue-status";
import { recordHeartbeat } from "@/lib/ai/worker/heartbeat";

import { db, resetDatabaseBeforeEach } from "./helpers";

resetDatabaseBeforeEach();

const beat = { workerId: "test-mac:1:abcd", planner: "fake", image: "fake", tryOn: "fake", startedAt: new Date("2026-12-01T05:00:00Z") };

describe("is a worker online", () => {
  it("is offline with no heartbeat, online after one, and offline again once it goes quiet", async () => {
    const now = new Date("2026-12-01T05:10:00Z");
    expect(await isWorkerOnline(db, now)).toBe(false);

    await recordHeartbeat(db, beat, now);
    expect(await isWorkerOnline(db, now)).toBe(true);
    expect(await isWorkerOnline(db, new Date(now.getTime() + WORKER_OFFLINE_AFTER_MS))).toBe(true);
    expect(await isWorkerOnline(db, new Date(now.getTime() + WORKER_OFFLINE_AFTER_MS + 1))).toBe(false);
  });

  it("reports a queued job's worker, and a running job as having one", async () => {
    const now = new Date("2026-12-01T05:10:00Z");
    expect(await pendingJob(db, "QUEUED", now)).toEqual({ state: "pending", position: "queued", workerOnline: false });
    expect(await pendingJob(db, "RUNNING", now)).toEqual({ state: "pending", position: "running", workerOnline: true });
    await recordHeartbeat(db, beat, now);
    expect(await pendingJob(db, "QUEUED", now)).toEqual({ state: "pending", position: "queued", workerOnline: true });
  });
});
