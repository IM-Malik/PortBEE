import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopyButton } from "@/components/ui/copy-button";
import { Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import type { RunLogLine, RunSnapshot } from "@/lib/backups/types";
import { cn } from "@/lib/utils";
import { formatClock } from "@/lib/dates";

function clock(iso: string) {
  return formatClock(iso);
}

function duration(from: string, to: string | null, now: number) {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 1000));
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

const levelColor: Record<RunLogLine["level"], string> = {
  info: "text-muted",
  ok: "text-up",
  warn: "text-idle",
  error: "text-down",
};

const KIND_LABEL: Record<RunSnapshot["kind"], string> = {
  manual: "Backup now",
  account: "Backup with the shared device logins",
  scheduled: "Scheduled backup",
};

/** The run's progress bar, what it is doing now, and its log in a panel that folds open. */
export function RunProgress({
  run,
  canCancel,
  onCancel,
  onDismiss,
  children,
}: {
  run: RunSnapshot;
  canCancel: boolean;
  onCancel: () => void;
  onDismiss: () => void;
  /** Shown once the run is over: the summary of what was saved. */
  children?: ReactNode;
}) {
  const running = run.state === "running";
  const [showLog, setShowLog] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const logBox = useRef<HTMLDivElement>(null);
  const stuckToBottom = useRef(true);

  // The elapsed time ticks while the run goes.
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  // New lines scroll into view, unless the reader scrolled up to look at older ones.
  useLayoutEffect(() => {
    const box = logBox.current;
    if (box && stuckToBottom.current) box.scrollTop = box.scrollHeight;
  }, [run.log.length, showLog]);

  const failed = run.results?.filter((row) => !row.ok).length ?? 0;
  const problems = run.log.filter((line) => line.level === "error" || line.level === "warn").length;
  const whole = Math.min(Math.floor(run.done), run.total);
  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;
  const status = running
    ? cancelling
      ? "Cancelling…"
      : run.current
        ? `Backing up ${run.current}`
        : "Starting…"
    : run.state === "done"
      ? failed
        ? `Finished, ${failed} failed`
        : "Finished"
      : run.state === "cancelled"
        ? "Cancelled"
        : "Stopped";
  const logText = run.log
    .map(
      (line) =>
        `${line.at}  ${line.level.toUpperCase().padEnd(5)}  ${line.device ? `${line.device}: ` : ""}${line.text}`,
    )
    .join("\n");

  return (
    <Panel
      title={
        <span className="flex flex-wrap items-baseline gap-x-2">
          {run.label
            ? `${run.kind === "scheduled" ? "Scheduled job" : "Backup job"}: ${run.label}`
            : KIND_LABEL[run.kind]}
          <span className="text-xs font-normal text-muted">
            {run.by ? `by ${run.by} · ` : ""}
            {duration(run.startedAt, run.finishedAt, now)}
          </span>
        </span>
      }
      actions={
        running ? (
          canCancel ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={cancelling}
              onClick={() => {
                setCancelling(true);
                onCancel();
              }}
            >
              <X aria-hidden="true" />
              Cancel
            </Button>
          ) : null
        ) : (
          <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        )
      }
      bodyClassName="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
          <span
            className={cn(
              "min-w-0 truncate",
              running ? "text-fg" : run.state === "done" && !failed ? "text-up" : "text-idle",
            )}
            aria-live="polite"
          >
            {status}
          </span>
          <span className="shrink-0 text-xs tabular-nums text-muted">
            {whole} of {run.total} {run.total === 1 ? "device" : "devices"} · {percent}%
          </span>
        </div>
        <Progress done={run.done} total={run.total || 1} className="h-2 rounded-full" />
      </div>

      {run.error && run.state === "failed" ? (
        <p className="text-sm text-down">{run.error}</p>
      ) : null}
      {children}

      <Collapsible open={showLog} onOpenChange={setShowLog}>
        <div className="flex items-center justify-between gap-2">
          <CollapsibleTrigger className="flex items-center gap-1.5 text-sm text-muted hover:text-fg">
            {showLog ? (
              <ChevronDown className="size-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-4" aria-hidden="true" />
            )}
            {showLog ? "Hide log" : "Show log"}
            <span className="text-xs tabular-nums">
              ({run.log.length} {run.log.length === 1 ? "line" : "lines"}
              {problems ? (
                <>
                  ,{" "}
                  <span className="text-down">
                    {problems} {problems === 1 ? "problem" : "problems"}
                  </span>
                </>
              ) : null}
              )
            </span>
          </CollapsibleTrigger>
          {showLog ? <CopyButton value={logText} label="Copy the log" /> : null}
        </div>
        <CollapsibleContent>
          <div
            ref={logBox}
            onScroll={(event) => {
              const box = event.currentTarget;
              stuckToBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
            }}
            className="mt-2 max-h-72 overflow-auto rounded-md border border-border bg-raised/50 px-3 py-2 font-mono text-xs leading-relaxed"
            role="log"
            aria-label="Backup log"
          >
            {run.log.length === 0 ? <p className="text-muted">Nothing logged yet.</p> : null}
            {run.log.map((line, index) => (
              <div key={index} className="flex gap-3">
                <span className="shrink-0 text-faint">{clock(line.at)}</span>
                <span
                  className={cn("min-w-0 whitespace-pre-wrap break-words", levelColor[line.level])}
                >
                  {line.device ? (
                    <span className="font-semibold text-fg">{line.device}: </span>
                  ) : null}
                  {line.text}
                </span>
              </div>
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Panel>
  );
}
