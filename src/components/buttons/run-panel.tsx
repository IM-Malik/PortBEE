import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button as UiButton } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopyButton } from "@/components/ui/copy-button";
import { Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { Status } from "@/components/ui/status";
import type { ButtonDeviceResult, ButtonLogLine, ButtonRun } from "@/lib/buttons/types";
import { cn } from "@/lib/utils";
import { formatClock, formatDateTime } from "@/lib/dates";

function clock(iso: string) {
  return formatClock(iso);
}

function when(iso: string) {
  return formatDateTime(iso, iso);
}

function duration(from: string, to: string | null, now: number) {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 1000));
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

const levelColor: Record<ButtonLogLine["level"], string> = {
  info: "text-muted",
  ok: "text-up",
  warn: "text-idle",
  error: "text-down",
};

/** What one device printed. Open at first when it failed, or when only a few devices ran. */
function DeviceOutput({ result, few }: { result: ButtonDeviceResult; few: boolean }) {
  const problems = result.problems ?? [];
  const [open, setOpen] = useState(!result.ok || problems.length > 0 || few);
  const label = result.name ? `${result.name} (${result.ip})` : result.ip;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-md border border-border">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm text-fg">
          {open ? (
            <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
          )}
          <span className="truncate font-medium">{label}</span>
        </CollapsibleTrigger>
        {!result.ok ? (
          <Status kind="down">Failed</Status>
        ) : problems.length ? (
          <Status kind="idle">Check output</Status>
        ) : (
          <Status kind="up">Done</Status>
        )}
        {result.output ? (
          <CopyButton value={result.output} label={`Copy the output of ${label}`} />
        ) : null}
      </div>
      <CollapsibleContent>
        {result.error ? (
          <p className="border-t border-border px-3 py-1.5 text-xs text-down">{result.error}</p>
        ) : null}
        {problems.length ? (
          <div className="border-t border-border bg-idle/10 px-3 py-1.5 text-xs text-idle">
            The commands ran, but the device reported{" "}
            {problems.length === 1 ? "an error" : `${problems.length} errors`}:
            <ul className="mt-1 list-disc pl-4 font-mono">
              {problems.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <pre className="max-h-80 overflow-auto border-t border-border bg-raised/50 px-3 py-2 font-mono text-xs leading-relaxed text-fg">
          {result.output || "(the device printed nothing)"}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A button's run: progress while it goes, then each device's output; the step log folds open. */
export function RunPanel({
  run,
  onCancel,
  onDismiss,
}: {
  run: ButtonRun;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  const running = run.state === "running";
  const [cancelling, setCancelling] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const failed = run.results.filter((item) => !item.ok).length;
  const flagged = run.results.filter((item) => item.problems?.length).length;
  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;
  const status = running
    ? cancelling
      ? "Cancelling…"
      : run.current
        ? `Running on ${run.current}`
        : "Starting…"
    : run.state === "done"
      ? failed || flagged
        ? `Finished${failed ? `, ${failed} failed` : ""}${flagged ? `, ${flagged} reported errors` : ""}`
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
          {run.buttonName}
          <span className="text-xs font-normal text-muted">
            {run.by ? `by ${run.by} · ` : ""}
            {running
              ? duration(run.startedAt, null, now)
              : `${when(run.startedAt)} · ${duration(run.startedAt, run.finishedAt, now)}`}
          </span>
        </span>
      }
      actions={
        running ? (
          <UiButton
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
          </UiButton>
        ) : (
          <UiButton type="button" size="sm" variant="ghost" onClick={onDismiss}>
            Close
          </UiButton>
        )
      }
      bodyClassName="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
          <span
            className={cn(
              "min-w-0 truncate",
              running
                ? "text-fg"
                : run.state === "done" && !failed && !flagged
                  ? "text-up"
                  : "text-idle",
            )}
            aria-live="polite"
          >
            {status}
          </span>
          <span className="shrink-0 text-xs tabular-nums text-muted">
            {Math.min(Math.floor(run.done), run.total)} of {run.total}{" "}
            {run.total === 1 ? "device" : "devices"} · {percent}%
          </span>
        </div>
        <Progress done={run.done} total={run.total || 1} className="h-2 rounded-full" />
      </div>

      {run.results.length ? (
        <div className="flex flex-col gap-2">
          {run.results.map((result, index) => (
            <DeviceOutput key={`${result.ip}-${index}`} result={result} few={run.total <= 2} />
          ))}
        </div>
      ) : null}

      <Collapsible>
        <div className="flex items-center justify-between gap-2">
          <CollapsibleTrigger className="group flex items-center gap-1.5 text-sm text-muted hover:text-fg">
            <ChevronRight
              className="size-4 transition-transform group-data-[state=open]:rotate-90"
              aria-hidden="true"
            />
            Steps ({run.log.length})
          </CollapsibleTrigger>
          <CopyButton value={logText} label="Copy the steps" />
        </div>
        <CollapsibleContent>
          <div
            className="mt-2 max-h-60 overflow-auto rounded-md border border-border bg-raised/50 px-3 py-2 font-mono text-xs leading-relaxed"
            role="log"
          >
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
