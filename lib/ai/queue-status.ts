import type { PrismaClient } from "@/lib/db/client";

// Is anything going to run a queued job? AI jobs only run while a worker is on (the developer's Mac for
// now). Without one a job waits in the queue for ever, and the customer used to watch a spinner for up to
// 12 minutes before being told anything. Each worker records a heartbeat on a timer, also while it is busy
// with a long job, so "no heartbeat for a while" means no worker at all.

/** How often a running worker records that it is alive (worker/index.ts). */
export const HEARTBEAT_EVERY_MS = 10_000;
/** A worker silent for this long is gone: three missed heartbeats. */
export const WORKER_OFFLINE_AFTER_MS = 30_000;

export async function isWorkerOnline(db: PrismaClient, now: Date = new Date()): Promise<boolean> {
  const live = await db.workerHeartbeat.count({ where: { lastSeenAt: { gte: new Date(now.getTime() - WORKER_OFFLINE_AFTER_MS) } } });
  return live > 0;
}

/** What a status screen shows for a job not finished yet. `workerOnline` is false only for a queued job no worker will pick up. */
export type PendingJob = { state: "pending"; position: "queued" | "running"; workerOnline: boolean };

export async function pendingJob(db: PrismaClient, status: "QUEUED" | "RUNNING", now: Date = new Date()): Promise<PendingJob> {
  if (status === "RUNNING") {
    return { state: "pending", position: "running", workerOnline: true };
  }
  return { state: "pending", position: "queued", workerOnline: await isWorkerOnline(db, now) };
}
