import { AlertTriangle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { getRenewalNotice } from "@/lib/renewals/functions";
import type { RenewalNotice } from "@/lib/renewals/logic";
import { cn } from "@/lib/utils";

const HIDDEN_KEY = "portbee.renewals-notice-hidden";
/** Looked at again every so often, so a page left open still notices a date passing. */
const REFRESH_MS = 30 * 60_000;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function things(counts: { certificates: number; licenses: number }): string {
  const parts = [
    counts.certificates ? plural(counts.certificates, "certificate") : "",
    counts.licenses ? plural(counts.licenses, "license") : "",
  ].filter(Boolean);
  return parts.join(" and ");
}

function when(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

/**
 * Shown to everyone signed in when a certificate or license has ended or ends soon (Certs &
 * licenses → Alerts sets how soon, or turns it off). People who can open Certs & Licenses also
 * see which ones and a button to go there; everyone else is told who can deal with it.
 */
export function RenewalsNotice({ onOpen }: { onOpen: () => void }) {
  const [notice, setNotice] = useState<(RenewalNotice & { canOpen: boolean }) | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);

  useEffect(() => {
    try {
      setHidden(window.sessionStorage.getItem(HIDDEN_KEY));
    } catch {
      // Storage blocked: it simply shows again after a refresh.
    }
    let alive = true;
    const load = () =>
      void getRenewalNotice()
        .then((next) => alive && setNotice(next))
        .catch(() => undefined);
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  if (!notice || hidden === notice.key) return null;

  const expired = notice.expired.certificates + notice.expired.licenses;
  const soon = notice.soon.certificates + notice.soon.licenses;
  const urgent = expired > 0 || (notice.nearest !== null && notice.nearest <= 7);
  const sentences = [
    expired ? `${things(notice.expired)} ${expired === 1 ? "has" : "have"} expired.` : "",
    soon
      ? `${things(notice.soon)} ${soon === 1 ? "ends" : "end"} within ${notice.days} days${notice.nearest !== null ? (soon === 1 ? `, ${when(notice.nearest)}` : `, the first ${when(notice.nearest)}`) : ""}.`
      : "",
  ].filter(Boolean);
  const shown = notice.items.slice(0, 3);

  function hide() {
    setHidden(notice!.key);
    try {
      window.sessionStorage.setItem(HIDDEN_KEY, notice!.key);
    } catch {
      // ignore
    }
  }

  return (
    <div
      role="status"
      className={cn(
        "mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 text-sm",
        urgent ? "border-down/30 bg-down/10 text-down" : "border-idle/30 bg-idle/10 text-idle",
      )}
    >
      <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-60 flex-1">
        {sentences.join(" ")}{" "}
        {notice.canOpen ? (
          shown.length ? (
            <span className="text-fg/80">
              {shown
                .map((item) => `${item.name} (${item.days < 0 ? "expired" : when(item.days)})`)
                .join(", ")}
              {notice.items.length > shown.length
                ? ` and ${notice.items.length - shown.length} more`
                : ""}
              .
            </span>
          ) : null
        ) : (
          <span className="text-fg/80">
            Someone with access to Certs &amp; Licenses needs to renew{" "}
            {expired + soon === 1 ? "it" : "them"}.
          </span>
        )}
      </span>
      {notice.canOpen ? (
        <Button type="button" size="sm" variant="secondary" onClick={onOpen}>
          Open Certs &amp; Licenses
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={hide}
        aria-label="Dismiss until something changes"
      >
        <X aria-hidden="true" />
        Dismiss
      </Button>
    </div>
  );
}
