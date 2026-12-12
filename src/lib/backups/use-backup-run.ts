import { useCallback, useEffect, useRef, useState } from "react";
import { cancelBackupRun, getBackupRun, getLatestBackupRun } from "./functions";
import type { RunSnapshot } from "./types";

const POLL_MS = 700;
// A run that ended while you were on another tool is still shown this long after it ended.
const RECENT_MS = 5 * 60_000;

/**
 * Follows a backup run on the server: starts it, asks for its progress and new log lines every
 * moment until it is over, and cancels it. A run that is already going when the page opens (one
 * started before a reload, or the schedule), or that just ended, is picked up too.
 */
export function useBackupRun(onFinished: (run: RunSnapshot) => void) {
  const [run, setRun] = useState<RunSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped after every answer, so the next question is asked even when nothing changed.
  const [tick, setTick] = useState(0);
  const finished = useRef(onFinished);
  finished.current = onFinished;

  useEffect(() => {
    void getLatestBackupRun()
      .then((latest) => {
        const recent = latest?.finishedAt && Date.now() - Date.parse(latest.finishedAt) < RECENT_MS;
        if (latest && (latest.state === "running" || recent)) setRun(latest);
      })
      .catch(() => undefined);
  }, []);

  const id = run?.id ?? null;
  const running = run?.state === "running";
  const next = run?.next ?? 0;
  useEffect(() => {
    if (!id || !running) return;
    const timer = window.setTimeout(() => {
      void getBackupRun({ data: { id, from: next } })
        .then((latest) => {
          if (!latest) {
            setRun((prev) =>
              prev
                ? { ...prev, state: "failed", error: "The server restarted, so this run was lost." }
                : prev,
            );
            return;
          }
          setRun((prev) => (prev ? { ...latest, log: [...prev.log, ...latest.log] } : latest));
          if (latest.state !== "running") finished.current(latest);
        })
        // A missed answer (the server busy, a network blip) is simply asked again.
        .catch(() => undefined)
        .finally(() => setTick((n) => n + 1));
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [id, running, next, tick]);

  const start = useCallback(async (job: () => Promise<RunSnapshot>) => {
    setError(null);
    try {
      setRun(await job());
    } catch (err) {
      setError(err instanceof Error ? err.message : "The backup could not start.");
    }
  }, []);

  const cancel = useCallback(async () => {
    if (!id) return;
    try {
      await cancelBackupRun({ data: { id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel.");
    }
  }, [id]);

  return { run, running, error, start, cancel, dismiss: () => setRun(null) };
}
