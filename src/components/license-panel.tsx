import { ArrowRight, KeyRound, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Panel } from "@/components/ui/panel";
import { Status, type StatusKind } from "@/components/ui/status";
import { Textarea } from "@/components/ui/textarea";
import { FREE_LIMITS, LICENSE_CONTACT } from "@/lib/edition";
import {
  activateLicense,
  checkLicenseKey,
  deactivateLicense,
  getLicenseKey,
  trustServerClock,
} from "@/lib/license/functions";
import type {
  LicenseChange,
  LicenseInfo,
  LicensePayload,
  LicenseStatus,
} from "@/lib/license/types";
import { refreshLicense, useLicense } from "@/lib/license/use-license";
import { useMe } from "@/lib/users/me";
import { formatDate, formatDateTime } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";

function plan(name: string) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function headline(status: LicenseStatus): { kind: StatusKind; text: string } {
  switch (status.state) {
    case "none":
      return { kind: "off", text: "Community edition (free)" };
    case "invalid":
      // A genuine key that ended before this version came out (the maintenance window).
      return status.error.startsWith("Your license covers")
        ? { kind: "idle", text: "License doesn't cover this version" }
        : { kind: "down", text: "License key not valid" };
    case "active":
      return { kind: "up", text: `${plan(status.license.plan)} license` };
    case "expiring":
      return { kind: "idle", text: `${plan(status.license.plan)} license, expiring soon` };
    case "expired":
      return { kind: "down", text: `${plan(status.license.plan)} license expired` };
  }
}

function days(n: number) {
  return n === 1 ? "1 day" : `${n} days`;
}

export function LicensePanel() {
  const info = useLicense();
  const { status, limits, usage } = info;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // Only the owner can add, renew or remove the license.
  const isOwner = useMe().role === "owner";
  // The current key, so the owner can send it with a renewal request.
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const licenseId =
    status.state === "active" || status.state === "expiring" || status.state === "expired"
      ? status.license.id
      : null;
  useEffect(() => {
    if (!isOwner || !licenseId) return setCurrentKey(null);
    void getLicenseKey()
      .then(setCurrentKey)
      .catch(() => setCurrentKey(null));
  }, [isOwner, licenseId]);

  // Counts change in other tools; fetch fresh numbers whenever this page is opened.
  useEffect(() => {
    void refreshLicense().catch(() => undefined);
  }, []);

  async function run(
    action: () => Promise<LicenseInfo>,
    done: (next: LicenseInfo) => string,
  ): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await action();
      await refreshLicense(next);
      setNotice(done(next));
      setConfirmRemove(false);
      return true;
    } catch (err) {
      setError(friendlyError(err, "Could not change the license. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const head = headline(status);
  const licensed =
    status.state === "active" || status.state === "expiring" || status.state === "expired";

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Panel title="This server">
        <div className="flex flex-col gap-4">
          <Status kind={head.kind}>{head.text}</Status>
          <BuildLine />

          {licensed ? (
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="text-muted">Licensed to</dt>
              <dd className="font-medium text-fg">{status.license.customer}</dd>
              <dt className="text-muted">Valid until</dt>
              <dd className="text-fg">
                {status.license.expires}
                <span className="ml-2 text-xs text-muted">
                  {status.daysLeft > 0
                    ? `${days(status.daysLeft)} left`
                    : status.daysLeft === 0
                      ? "last day"
                      : `ended ${days(-status.daysLeft)} ago`}
                </span>
              </dd>
              <dt className="text-muted">License id</dt>
              <dd className="font-mono text-xs text-muted">{status.license.id}</dd>
              <dt className="text-muted">Works on</dt>
              <dd className="text-xs text-muted">
                {status.license.lock || status.license.install
                  ? "This installation only"
                  : "Any installation"}
              </dd>
            </dl>
          ) : null}

          {info.installId ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border px-3 py-2">
              <span className="text-xs text-muted">Installation ID</span>
              <span className="font-mono text-sm font-medium tracking-wide text-fg">
                {info.installId}
              </span>
              <CopyButton value={info.installId} label="Copy the installation ID" />
              <span className="w-full text-[11px] leading-relaxed text-muted">
                Send this with an order: the license key you get works on this installation only.
              </span>
            </div>
          ) : null}
          {licensed && isOwner ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-raised/60 px-3 py-2 text-xs text-muted">
              <span className="min-w-48 flex-1">
                Want more time or a bigger plan? You can renew or upgrade at any time; days you have
                left are kept.
                {LICENSE_CONTACT ? (
                  <>
                    {" "}
                    Contact <span className="font-medium text-fg">{LICENSE_CONTACT}</span>.
                  </>
                ) : null}
              </span>
              <CopyButton
                value={[
                  "PortBee license renewal / upgrade request",
                  `Customer: ${status.license.customer}`,
                  `Current plan: ${plan(status.license.plan)}`,
                  `License id: ${status.license.id}`,
                  `Installation ID: ${info.installId}`,
                  `Valid until: ${status.license.expires}`,
                  `Current key: ${currentKey ?? "(see Settings → License)"}`,
                ].join("\n")}
                label="Copy details for renewal"
              />
              <span className="text-[11px]">Copy details</span>
            </div>
          ) : null}

          {status.state === "expiring" ? (
            <p className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle">
              This license ends on {status.license.expires}. After that the free limits apply again.
              Nothing is deleted, but only the first {FREE_LIMITS.switches} devices,{" "}
              {FREE_LIMITS.subnets} IPAM networks, {FREE_LIMITS.renewals} certificates and licenses,
              and {FREE_LIMITS.buttons} buttons (with up to {FREE_LIMITS.buttonDevices} devices
              each) keep working; the rest become read-only until you paste a renewed key here.
            </p>
          ) : null}
          {status.state === "expired" ? (
            <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-xs leading-relaxed text-down">
              This license ended on {status.license.expires}, so the free limits apply. Everything
              you saved is still here; what is past the free limits is read-only until you paste a
              renewed key below.
            </p>
          ) : null}
          {status.state === "invalid" && info.build.state !== "unofficial" ? (
            <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-xs leading-relaxed text-down">
              {status.error} The free limits apply until a valid key is added.
            </p>
          ) : null}

          <div className="overflow-hidden rounded-md border border-border">
            <table className="w-full text-left text-sm">
              <thead className="bg-raised text-xs text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Limit</th>
                  <th className="px-3 py-2 font-medium">In use</th>
                  <th className="px-3 py-2 font-medium">Allowed</th>
                </tr>
              </thead>
              <tbody>
                <UsageRow label="Devices" used={usage.switches} limit={limits.switches} />
                <UsageRow label="IPAM networks" used={usage.subnets} limit={limits.subnets} />
                <UsageRow
                  label="Certificates & licenses"
                  used={usage.renewals}
                  limit={limits.renewals}
                />
                <UsageRow label="Buttons" used={usage.buttons} limit={limits.buttons} />
              </tbody>
            </table>
          </div>

          {!isOwner ? (
            <p className="text-xs text-muted">
              Only the owner account can add, renew or remove the license.
            </p>
          ) : licensed || status.state === "invalid" ? (
            confirmRemove ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>
                  Remove the license from this server? The free limits will apply. Nothing is
                  deleted.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => deactivateLicense(),
                      () => "License removed. The free limits apply.",
                    )
                  }
                >
                  Remove
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmRemove(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmRemove(true)}
                >
                  Remove license
                </Button>
              </div>
            )
          ) : null}
        </div>
      </Panel>

      <Panel
        title={licensed ? "Renew, extend or upgrade" : "Add a license"}
        className={isOwner ? undefined : "hidden"}
      >
        <KeyForm
          licensed={licensed}
          busy={busy}
          onActivate={(key, confirmed) =>
            run(
              () => activateLicense({ data: { key, confirmed } }),
              (next) =>
                next.status.state === "active" || next.status.state === "expiring"
                  ? `Done: ${plan(next.status.license.plan)} license for ${next.status.license.customer}, valid until ${next.status.license.expires}.`
                  : "Saved.",
            )
          }
          error={error}
          notice={notice}
        />
      </Panel>
    </div>
  );
}

const KIND_TEXT: Record<LicenseChange["kind"], string> = {
  new: "New license",
  renewal: "Renewal",
  upgrade: "Upgrade",
  downgrade: "Downgrade",
  same: "Already active",
  change: "Replacement",
};

function limitsText(license: LicensePayload) {
  const n = (value: number | null, word: string) =>
    value === null ? `unlimited ${word}` : `${value} ${word}`;
  return `${n(license.switches, "devices")}, ${n(license.subnets, "IPAM networks")}`;
}

/** Paste a key, see what it would change, then activate. */
function KeyForm({
  licensed,
  busy,
  onActivate,
  error,
  notice,
}: {
  licensed: boolean;
  busy: boolean;
  onActivate: (key: string, confirmed: boolean) => Promise<boolean> | void;
  error: string | null;
  notice: string | null;
}) {
  const [key, setKey] = useState("");
  const [change, setChange] = useState<LicenseChange | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  // Check the key as soon as it looks complete, so the owner sees what it does before activating.
  useEffect(() => {
    setChange(null);
    setProblem(null);
    setConfirmed(false);
    const clean = key.replace(/\s+/g, "");
    if (!/^(PB1|PCS1)\.[\w-]+\.[\w-]+$/.test(clean)) return;
    let alive = true;
    setChecking(true);
    const timer = window.setTimeout(() => {
      void checkLicenseKey({ data: { key: clean } })
        .then((result) => alive && setChange(result))
        .catch(
          (err: unknown) =>
            alive && setProblem(friendlyError(err, "This key could not be checked.")),
        )
        .finally(() => alive && setChecking(false));
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [key]);

  const needsConfirm = (change?.warnings.length ?? 0) > 0;
  const canActivate =
    change !== null && change.kind !== "same" && (!needsConfirm || confirmed) && !busy;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canActivate) return;
        void Promise.resolve(onActivate(key.replace(/\s+/g, ""), confirmed)).then((ok) => {
          if (ok !== false) setKey("");
        });
      }}
    >
      <p className="text-sm leading-relaxed text-muted">
        {licensed
          ? "Paste the new key you received to renew early, add years, or move to another plan. Time you have left is kept: a renewal key starts where your current one ends."
          : "Paste the license key you received."}{" "}
        Keys start with <span className="font-mono text-fg">PB1.</span> and are checked offline.
      </p>
      <Textarea
        aria-label="License key"
        value={key}
        onChange={(event) => setKey(event.target.value)}
        spellCheck={false}
        rows={4}
        placeholder="PB1.…"
        className="break-all font-mono text-xs"
      />
      {checking ? <p className="text-xs text-muted">Checking the key…</p> : null}
      {problem ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          {problem}
        </p>
      ) : null}

      {change ? (
        <div className="rounded-md border border-border bg-raised/50 px-3 py-3 text-sm">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Badge variant={change.kind === "downgrade" ? "default" : "accent"}>
              {KIND_TEXT[change.kind]}
            </Badge>
            {change.current && change.current.plan !== change.next.plan ? (
              <span className="flex items-center gap-1.5 font-medium text-fg">
                {plan(change.current.plan)}{" "}
                <ArrowRight className="size-3.5 text-muted" aria-hidden="true" />{" "}
                {plan(change.next.plan)}
              </span>
            ) : (
              <span className="font-medium text-fg">{plan(change.next.plan)}</span>
            )}
            <span className="text-muted">for {change.next.customer}</span>
          </div>
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-muted">Valid until</dt>
            <dd className="text-fg">
              {change.next.expires}
              {change.current && change.daysDiff !== 0 ? (
                <span
                  className={
                    change.daysDiff > 0 ? "ml-2 text-xs text-up" : "ml-2 text-xs text-down"
                  }
                >
                  {change.daysDiff > 0 ? `+${change.daysDiff}` : change.daysDiff} days vs. now (
                  {change.current.expires})
                </span>
              ) : null}
            </dd>
            <dt className="text-muted">Limits</dt>
            <dd className="text-fg">{limitsText(change.next)}</dd>
          </dl>
          {change.notes.map((text) => (
            <p key={text} className="mt-2 text-xs text-muted">
              {text}
            </p>
          ))}
          {change.kind === "same" ? (
            <p className="mt-2 text-xs text-muted">This key is the one already in use.</p>
          ) : null}
          {needsConfirm ? (
            <div className="mt-3 rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs text-idle">
              <ul className="list-disc space-y-1 pl-4">
                {change.warnings.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
              <label className="mt-2 flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  className="size-3.5"
                />
                I understand, use this key anyway
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          disabled={!canActivate}
          whyDisabled={
            busy || checking
              ? null
              : change === null
                ? "Paste or upload the license key first."
                : change.kind === "same"
                  ? null
                  : needsConfirm && !confirmed
                    ? 'Tick "I understand" above first.'
                    : null
          }
        >
          <KeyRound aria-hidden="true" />
          {busy
            ? "Activating…"
            : change?.kind === "upgrade"
              ? "Upgrade"
              : change?.kind === "renewal"
                ? "Renew"
                : licensed
                  ? "Use this key"
                  : "Activate"}
        </Button>
      </div>
      {error && change ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          {error}
        </p>
      ) : null}
      {notice && !key.trim() ? (
        <p className="rounded-md border border-up/30 bg-up/10 px-3 py-2 text-sm text-up">
          {notice}
        </p>
      ) : null}
      <p className="text-xs leading-relaxed text-muted">
        The Community edition is free: up to {FREE_LIMITS.switches} devices (switches, firewalls,
        controllers) and {FREE_LIMITS.subnets} IPAM networks. Pro and Enterprise licenses run for a
        year or more and can be renewed or upgraded at any time.
      </p>
    </form>
  );
}

function UsageRow({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const over = limit !== null && used > limit;
  const full = limit !== null && used >= limit;
  return (
    <tr className="border-t border-border">
      <td className="px-3 py-2 text-fg">{label}</td>
      <td
        className={
          over
            ? "px-3 py-2 tabular-nums text-down"
            : full
              ? "px-3 py-2 tabular-nums text-idle"
              : "px-3 py-2 tabular-nums text-fg"
        }
      >
        {used}
      </td>
      <td className="px-3 py-2 tabular-nums text-muted">{limit === null ? "Unlimited" : limit}</td>
    </tr>
  );
}

/** A strip above every tool while a license is about to end or has ended. Hidden for the session once dismissed. */
export function LicenseNotice({ onOpen }: { onOpen: () => void }) {
  const { status, build } = useLicense();
  const isOwner = useMe().role === "owner";
  const [hidden, setHidden] = useState<string | null>(null);
  const [clockBusy, setClockBusy] = useState(false);
  const [clockError, setClockError] = useState<string | null>(null);
  async function clockIsRight() {
    setClockBusy(true);
    setClockError(null);
    try {
      await trustServerClock();
      await refreshLicense();
    } catch (err) {
      setClockError(
        friendlyError(err, "Could not save that the server clock is right. Try again."),
      );
    } finally {
      setClockBusy(false);
    }
  }
  // Only the owner can renew, so only the owner gets the full banner. Everyone else is told once
  // (it stays hidden after Dismiss, in this browser) when the license has ended, with nothing to click.
  const othersNotice =
    status.state === "expired"
      ? {
          id: `others-expired-${status.license.expires}`,
          tone: "border-idle/30 bg-idle/10 text-idle",
          text: `PortBee's license ended on ${formatDate(status.license.expires)}, so the free limits apply: some items are read-only until it is renewed. Only the PortBee owner can renew it.`,
        }
      : null;
  const behind =
    status.state === "active" || status.state === "expiring" || status.state === "expired"
      ? status.clockBehind
      : undefined;
  const ownerNotice = behind
    ? {
        id: `clock-${behind.slice(0, 10)}`,
        tone: "border-down/30 bg-down/10 text-down",
        text: `This server's clock is behind: PortBee has already seen ${formatDateTime(behind)}. The license is counted from that time until the clock is right again. Set the server's date and time correctly (NTP).`,
      }
    : status.state === "expiring"
      ? {
          id: `expiring-${status.license.expires}`,
          tone: "border-idle/30 bg-idle/10 text-idle",
          text: `Your ${plan(status.license.plan)} license ends ${status.daysLeft === 0 ? "today" : `in ${days(status.daysLeft)}`} (${formatDate(status.license.expires)}). After that the free limits apply. Nothing is deleted.`,
        }
      : status.state === "expired"
        ? {
            id: `expired-${status.license.expires}`,
            tone: "border-down/30 bg-down/10 text-down",
            text: `Your ${plan(status.license.plan)} license ended on ${formatDate(status.license.expires)}. Free limits now apply: items over those limits are read-only, not scanned, backed up or alerted on, until you renew. Nothing is deleted.`,
          }
        : status.state === "invalid"
          ? {
              id: "invalid",
              tone: "border-down/30 bg-down/10 text-down",
              text:
                build.state === "unofficial"
                  ? "This copy of PortBee is an unofficial build, so the license key isn't used and the free limits apply. See Settings → License."
                  : status.error.startsWith("Your license covers")
                    ? status.error
                    : "The saved license key is not valid. The free limits apply.",
            }
          : null;
  const notice = isOwner ? ownerNotice : othersNotice;
  const store = () => (isOwner ? window.sessionStorage : window.localStorage);

  useEffect(() => {
    try {
      setHidden(store().getItem("portbee.license-notice-hidden"));
    } catch {
      // Storage blocked: the notice simply shows again after a refresh.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read again only when the viewer changes
  }, [isOwner]);

  if (!notice || hidden === notice.id) return null;

  function hide() {
    setHidden(notice!.id);
    try {
      store().setItem("portbee.license-notice-hidden", notice!.id);
    } catch {
      // ignore
    }
  }

  return (
    <div
      className={`mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 text-sm ${notice.tone}`}
    >
      <span className="min-w-60 flex-1">
        {notice.text}
        {isOwner && behind ? (
          <span className="mt-1 block text-xs">
            If the date and time on this server are right now (it was ahead before, say after a
            restore or a wrong date), say so: license dates then count from now. This is recorded in
            the audit log.
          </span>
        ) : null}
        {clockError ? <span className="mt-1 block text-xs font-medium">{clockError}</span> : null}
      </span>
      {isOwner && behind ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={clockBusy}
          onClick={() => void clockIsRight()}
        >
          {clockBusy ? "Saving…" : "The clock is right now"}
        </Button>
      ) : null}
      {isOwner ? (
        <Button type="button" size="sm" variant="secondary" onClick={onOpen}>
          License
        </Button>
      ) : null}
      <Button type="button" size="sm" variant="ghost" onClick={hide}>
        Dismiss
      </Button>
    </div>
  );
}

/** Official release, unofficial (modified or unsigned) copy, or development: shown on the License page. */
function BuildLine() {
  const { build } = useLicense();
  if (build.state === "official") {
    return (
      <p className="flex items-center gap-2 text-xs text-muted">
        <ShieldCheck className="size-3.5 text-up" aria-hidden="true" />
        Official build {build.version}, signed {formatDate(build.signedAt)}
      </p>
    );
  }
  if (build.state === "development") {
    return (
      <p className="text-xs text-muted">Development build (run from the source, not a release)</p>
    );
  }
  if (build.state === "developer") {
    return (
      <p className="flex items-center gap-2 text-xs text-muted" title={build.reason}>
        <ShieldCheck className="size-3.5 text-idle" aria-hidden="true" />
        Developer build: not an official release, allowed on this installation by its developer key
      </p>
    );
  }
  return (
    <div className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-xs leading-relaxed text-down">
      <p className="flex items-center gap-2 font-semibold">
        <ShieldAlert className="size-3.5" aria-hidden="true" />
        Unofficial build
      </p>
      <p className="mt-1">
        {build.reason} This copy has been modified or isn't a signed release, so it can't use
        license keys and the Community limits apply. Install an official release to use a license.
      </p>
      {build.changed.length ? (
        <details className="mt-1.5">
          <summary className="cursor-pointer">Which files</summary>
          <ul className="mt-1 font-mono text-[11px]">
            {build.changed.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
