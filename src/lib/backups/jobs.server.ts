import { randomUUID } from "node:crypto";
import type { RunReporter } from "./run.server.ts";
import type { RunLogLine, RunResult, RunSnapshot } from "./types.ts";

/**
 * Backup runs in progress, kept in memory so the page can follow one live: it starts a run, then
 * asks for the progress and the new log lines every moment until the run is over. A run keeps
 * going if the page is closed or reloaded; opening the page again picks it up.
 * Finished runs are kept for a while so their log can still be read.
 */
type Job = Omit<RunSnapshot, "log" | "next"> & { log: RunLogLine[]; controller: AbortController };

const KEEP_MS = 60 * 60_000;
const MAX_LINES = 5000;
const MAX_JOBS = 20;

// The dev server can load this file twice (once per module graph); both must see the same runs.
const shared = globalThis as { __portbeeBackupJobs?: Map<string, Job> };
const jobs = (shared.__portbeeBackupJobs ??= new Map<string, Job>());

function prune(now = Date.now()) {
  for (const [id, job] of jobs) {
    if (job.finishedAt && now - Date.parse(job.finishedAt) > KEEP_MS) jobs.delete(id);
  }
  const finished = [...jobs.values()]
    .filter((job) => job.finishedAt)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  while (jobs.size > MAX_JOBS && finished.length) jobs.delete(finished.shift()!.id);
}

/**
 * Starts `work` in the background and returns its id at once, with a promise for when it is over
 * (it never rejects). `work` gets a reporter for its steps and a signal that fires on Cancel.
 */
export function startJob(
  kind: RunSnapshot["kind"],
  by: string | null,
  work: (report: RunReporter, signal: AbortSignal) => Promise<RunResult[]>,
  /** The saved job's name, shown on the run. */
  label: string | null = null,
): { id: string; finished: Promise<void> } {
  prune();
  const job: Job = {
    id: randomUUID(),
    kind,
    label,
    by,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    state: "running",
    done: 0,
    total: 0,
    current: null,
    log: [],
    results: null,
    error: null,
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  const report: RunReporter = {
    log(level, text, device = null) {
      if (job.log.length < MAX_LINES)
        job.log.push({ at: new Date().toISOString(), level, device, text });
    },
    progress(done, total, current) {
      job.done = done;
      job.total = total;
      job.current = current;
    },
  };
  const finished = work(report, job.controller.signal)
    .then((results) => {
      job.results = results;
      job.state = job.controller.signal.aborted ? "cancelled" : "done";
    })
    .catch((err: unknown) => {
      job.error = err instanceof Error ? err.message : String(err);
      job.state = job.controller.signal.aborted ? "cancelled" : "failed";
      report.log("error", `The run stopped: ${job.error}`);
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
      job.current = null;
      const results = job.results ?? [];
      const failed = results.filter((row) => !row.ok).length;
      if (job.state === "done") {
        report.log(
          failed ? "warn" : "ok",
          `Finished: ${results.length - failed} backed up, ${failed} failed.`,
        );
      }
    });
  return { id: job.id, finished };
}

/** The run's state, with the log lines from index `from` on. */
export function jobSnapshot(id: string, from = 0): RunSnapshot | null {
  const job = jobs.get(id);
  if (!job) return null;
  const { controller: _controller, log, ...rest } = job;
  return { ...rest, log: log.slice(Math.max(0, from)), next: log.length };
}

/** The newest run, so a reloaded page can show it again. */
export function latestJob(): RunSnapshot | null {
  prune();
  const newest = [...jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  return newest ? jobSnapshot(newest.id) : null;
}

/** True when a run is going; only one runs at a time, so two never log into the same device at once. */
export function runningJob(): RunSnapshot | null {
  const job = [...jobs.values()].find((item) => item.state === "running");
  return job ? jobSnapshot(job.id) : null;
}

/** Stops a run: the device being backed up is disconnected and the rest are skipped. */
export function cancelJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job || job.state !== "running") return false;
  job.controller.abort();
  return true;
}
