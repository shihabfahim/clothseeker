// Client-safe: the waiting screens (AI box, start from a photo, try-on, 3D view) give up quickly when a
// queued job has no worker to run it, instead of polling for many minutes (see lib/ai/queue-status.ts).

/** How long a queued job may wait with no worker online before the screen says so: a worker that is just starting gets a moment. */
export const OFFLINE_GRACE_MS = 15_000;

export const OFFLINE_MESSAGE = "Our AI studio is offline right now, so this hasn't started. Please try again in a few minutes.";

/**
 * Follows a polled job: `update` returns true once the job has sat in the queue with no worker online for
 * OFFLINE_GRACE_MS in a row. Any poll that sees a worker (or the job running) starts the count again.
 */
export class OfflineWatch {
  private since: number | null = null;

  update(job: { position: "queued" | "running"; workerOnline: boolean }, now: number = Date.now()): boolean {
    if (job.position === "running" || job.workerOnline) {
      this.since = null;
      return false;
    }
    this.since ??= now;
    return now - this.since >= OFFLINE_GRACE_MS;
  }
}
