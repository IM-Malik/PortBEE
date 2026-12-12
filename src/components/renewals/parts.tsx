import { Building2, ExternalLink, Mail, Phone, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CopyButton } from "@/components/ui/copy-button";
import { daysLeft, daysText, levelFor, type Level } from "@/lib/renewals/logic";
import type { RenewCompany } from "@/lib/renewals/types";
import { cn } from "@/lib/utils";

/** Colours follow urgency: expired solid red, 7 days red outline, 30 days orange, 90 days grey. */
const LEVEL_CLASS: Record<Level, string> = {
  expired: "bg-down-led text-white",
  week: "bg-surface text-down ring-[1.5px] ring-inset ring-down",
  month: "bg-idle/15 text-idle ring-1 ring-inset ring-idle/40",
  quarter: "bg-raised text-muted ring-1 ring-inset ring-border-strong",
  ok: "text-muted",
};

/** "12 days", "Expired" ... coloured by how close it is. */
export function ExpiryBadge({ expires, className }: { expires: string; className?: string }) {
  const days = daysLeft(expires);
  const level = levelFor(days);
  const label =
    days === Number.POSITIVE_INFINITY
      ? "Never"
      : days < 0
        ? "Expired"
        : days === 0
          ? "Today"
          : days === 1
            ? "1 day"
            : `${days} days`;
  return (
    <span
      data-level={level}
      title={daysText(days)}
      className={cn(
        "pn-due inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums",
        days === Number.POSITIVE_INFINITY
          ? "bg-raised text-muted ring-1 ring-border"
          : LEVEL_CLASS[level],
        className,
      )}
    >
      {label}
    </span>
  );
}

/**
 * The renewal company's name. Clicking it reveals everything typed in about them, with links to
 * write or call.
 */
export function CompanyChip({ company }: { company: RenewCompany | undefined }) {
  // Where the card opens. Fixed to the window, so a table that scrolls sideways can't clip it.
  const [open, setOpen] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !box.current?.contains(event.target as Node)
      )
        setOpen(null);
    };
    const away = () => setOpen(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, [open]);

  function toggle(button: HTMLElement) {
    if (open) return setOpen(null);
    const rect = button.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 32);
    const left = Math.max(16, Math.min(rect.left, window.innerWidth - width - 16));
    // Open upwards when there's no room below.
    const up = rect.bottom + 300 > window.innerHeight && rect.top > 320;
    setOpen({ top: up ? rect.top - 8 : rect.bottom + 8, left, up });
  }

  if (!company) return <span className="text-faint">—</span>;
  return (
    <span ref={box} className="relative inline-block">
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          toggle(event.currentTarget);
        }}
        aria-expanded={open !== null}
        className="max-w-48 truncate text-left text-fg underline decoration-border-strong decoration-dotted underline-offset-4 hover:decoration-accent"
      >
        {company.name}
      </button>
      {open ? (
        <span
          role="dialog"
          aria-label={company.name}
          onClick={(event) => event.stopPropagation()}
          style={{
            top: open.top,
            left: open.left,
            transform: open.up ? "translateY(-100%)" : undefined,
          }}
          className="pn-panel fixed z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-surface p-3 text-left text-sm whitespace-normal shadow-lg"
        >
          <span className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-semibold text-fg">
              <Building2 className="size-4 text-muted" aria-hidden="true" />
              {company.name}
            </span>
            <button
              type="button"
              onClick={() => setOpen(null)}
              aria-label="Close"
              className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </span>
          <CompanyFacts company={company} />
        </span>
      ) : null}
    </span>
  );
}

function Fact({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  if (!value) return null;
  return (
    <span className="grid grid-cols-[6.5rem_1fr_auto] items-start gap-2">
      <span className="pt-0.5 text-xs text-muted">{label}</span>
      <span className="min-w-0 break-words whitespace-pre-wrap text-fg">{children ?? value}</span>
      <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} className="-my-1 size-6" />
    </span>
  );
}

export function CompanyFacts({ company }: { company: RenewCompany }) {
  const site =
    company.website && !/^https?:\/\//i.test(company.website)
      ? `https://${company.website}`
      : company.website;
  const empty =
    !company.contact &&
    !company.email &&
    !company.phone &&
    !company.website &&
    !company.account &&
    !company.address &&
    !company.notes;
  if (empty)
    return (
      <span className="text-xs text-muted">No contact details yet. Add them under Suppliers.</span>
    );
  return (
    <span className="flex flex-col gap-1.5">
      <Fact label="Contact" value={company.contact} />
      <Fact label="Email" value={company.email}>
        <a href={`mailto:${company.email}`} className="break-all text-accent hover:underline">
          <Mail className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" />
          {company.email}
        </a>
      </Fact>
      <Fact label="Phone" value={company.phone}>
        <a
          href={`tel:${company.phone.replace(/[^\d+]/g, "")}`}
          className="break-all text-accent hover:underline"
        >
          <Phone className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" />
          {company.phone}
        </a>
      </Fact>
      <Fact label="Website" value={company.website}>
        <a
          href={site}
          target="_blank"
          rel="noreferrer noopener"
          className="break-all text-accent hover:underline"
        >
          <ExternalLink className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" />
          {company.website}
        </a>
      </Fact>
      <Fact label="Account no." value={company.account} />
      <Fact label="Address" value={company.address} />
      <Fact label="Notes" value={company.notes} />
    </span>
  );
}

/** A select of renewal companies, with a "none" choice. */
export function CompanySelect({
  companies,
  value,
  onChange,
  className,
}: {
  companies: RenewCompany[];
  value: string | null;
  onChange: (id: string | null) => void;
  className?: string;
}) {
  return (
    <select
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value || null)}
      className={cn(
        "pn-field h-9 w-full rounded-md border border-field bg-surface px-2.5 text-sm text-fg",
        className,
      )}
    >
      <option value="">Not set</option>
      {[...companies]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((company) => (
          <option key={company.id} value={company.id}>
            {company.name}
          </option>
        ))}
    </select>
  );
}
