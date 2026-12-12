import { useNavParams } from "@/lib/nav/context";
import {
  Bell,
  Building2,
  Download,
  FileBadge,
  FileSpreadsheet,
  Plus,
  ScrollText,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import { isLocked } from "@/lib/edition";
import { getRenewals } from "@/lib/renewals/functions";
import { byExpiry, daysLeft, levelFor, type Level } from "@/lib/renewals/logic";
import { downloadWorkbook } from "@/lib/renewals/sheet-file";
import type { CertItem, LicenseItem, RenewalsView, RenewCompany } from "@/lib/renewals/types";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";
import { AlertsPanel } from "./renewals/alerts";
import { CertForm } from "./renewals/cert-form";
import { CertTable } from "./renewals/cert-table";
import { CompanyForm, CompanyTable } from "./renewals/companies";
import { LicenseForm } from "./renewals/license-form";
import { LicenseImport } from "./renewals/license-import";
import { LicenseTable } from "./renewals/license-table";
import { kindLabel } from "@/lib/renewals/format";
import { LEVEL_DOT } from "./renewals/levels";
import { CompanyChip, ExpiryBadge } from "./renewals/parts";
import { errorText, formatDate, matches } from "@/lib/renewals/format";
import { onTabKeys, tabClass } from "@/components/ui/tabs";

type Tab = "certs" | "licenses" | "companies" | "alerts";
const TAB_IDS: readonly Tab[] = ["certs", "licenses", "companies", "alerts"];
const ENDING_IDS: readonly Level[] = ["expired", "week", "month", "quarter"];
type Form =
  | { type: "cert"; item: CertItem | null }
  | { type: "license"; item: LicenseItem | null }
  | { type: "company"; item: RenewCompany | null }
  | { type: "import" }
  | null;

const FILTERS: { level: Level; label: string }[] = [
  { level: "expired", label: "Expired" },
  { level: "week", label: "Within 7 days" },
  { level: "month", label: "Within 30 days" },
  { level: "quarter", label: "Within 90 days" },
];

/** Within a step means "this close or closer": the 30-day filter includes the 7-day ones. */
function within(expires: string, filter: Level | null): boolean {
  if (!filter) return true;
  const level = levelFor(daysLeft(expires));
  const order: Level[] = ["expired", "week", "month", "quarter"];
  if (filter === "expired") return level === "expired";
  return level !== "expired" && level !== "ok" && order.indexOf(level) <= order.indexOf(filter);
}

export function RenewalsPanel() {
  const [view, setView] = useState<RenewalsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The list and the "ending soon" chip being filtered on are in the address (?tool=renewals&tab=licenses&ending=week).
  const [navParams, navUpdate] = useNavParams("renewals");
  const tab: Tab = TAB_IDS.find((id) => id === navParams.tab) ?? "certs";
  const setTab = (next: Tab) =>
    navUpdate({ tab: next === "certs" ? undefined : next, ending: undefined });
  const [query, setQuery] = useState("");
  const filter = ENDING_IDS.find((id) => id === navParams.ending) ?? null;
  const setFilter = (next: Level | null) => navUpdate({ ending: next ?? undefined }, true);
  const [form, setForm] = useState<Form>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canEdit = useCan("renewals", "manage");

  const load = useCallback(() => {
    void getRenewals()
      .then((next) => {
        setView(next);
        setError(null);
      })
      .catch((err: unknown) =>
        setError(errorText(err, "Could not load certificates and licenses.")),
      );
  }, []);

  useEffect(load, [load]);

  const used = view ? view.certs.length + view.licenses.length : 0;
  const full = view ? view.limit !== null && used >= view.limit : false;
  // Items past the limit (certificates first, then licenses, as the server counts them) are read-only.
  const lockedIds = useMemo(
    () =>
      new Set(
        [...(view?.certs ?? []), ...(view?.licenses ?? [])]
          .filter((_, index) => isLocked(index, view?.limit ?? null))
          .map((item) => item.id),
      ),
    [view],
  );

  const certs = useMemo(
    () =>
      (view?.certs ?? [])
        .filter((cert) => within(cert.expires, filter))
        .filter((cert) =>
          matches(
            query,
            cert.name,
            cert.appliesTo,
            cert.installedOn,
            cert.issuer,
            cert.notes,
            cert.details?.names.join(" "),
            cert.site?.host,
          ),
        )
        .sort(byExpiry),
    [view, query, filter],
  );
  const licenses = useMemo(
    () =>
      (view?.licenses ?? [])
        .filter((item) => within(item.expires, filter))
        .filter((item) =>
          matches(
            query,
            item.name,
            item.vendor,
            item.appliesTo,
            item.serial,
            item.contract,
            item.notes,
            kindLabel(item.kind),
          ),
        )
        .sort(byExpiry),
    [view, query, filter],
  );
  const companies = useMemo(
    () =>
      (view?.companies ?? []).filter((item) =>
        matches(query, item.name, item.contact, item.email, item.phone, item.account, item.notes),
      ),
    [view, query],
  );
  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of [...(view?.certs ?? []), ...(view?.licenses ?? [])]) {
      if (item.companyId) counts.set(item.companyId, (counts.get(item.companyId) ?? 0) + 1);
    }
    return counts;
  }, [view]);

  function saved(next: RenewalsView, text?: string) {
    setView(next);
    setForm(null);
    setNotice(text ?? null);
  }

  function changed(next: RenewalsView) {
    setView(next);
    setNotice(null);
  }

  function exportAll() {
    if (!view) return;
    const company = (id: string | null) =>
      view.companies.find((item) => item.id === id)?.name ?? "";
    downloadWorkbook(`portbee-renewals-${new Date().toISOString().slice(0, 10)}.xls`, [
      {
        name: "Certificates",
        rows: [
          [
            "Name",
            "What it's for",
            "Installed on",
            "Expires",
            "Days left",
            "Issued by",
            "Names",
            "Site",
            "Supplier",
            "Notes",
          ],
          ...[...view.certs]
            .sort(byExpiry)
            .map((cert) => [
              cert.name,
              cert.appliesTo,
              cert.installedOn,
              cert.expires || "Never",
              cert.expires ? String(daysLeft(cert.expires)) : "",
              cert.issuer,
              cert.details?.names.join(", ") ?? "",
              cert.site ? `${cert.site.host}:${cert.site.port}` : "",
              company(cert.companyId),
              cert.notes,
            ]),
        ],
      },
      {
        name: "Licenses",
        rows: [
          [
            "Product",
            "Type",
            "Vendor",
            "Covers",
            "Serial",
            "Contract",
            "Quantity",
            "Start",
            "End",
            "Days left",
            "Supplier",
            "Notes",
          ],
          ...[...view.licenses]
            .sort(byExpiry)
            .map((item) => [
              item.name,
              kindLabel(item.kind),
              item.vendor,
              item.appliesTo,
              item.serial,
              item.contract,
              item.quantity,
              item.starts,
              item.expires || "Never",
              item.expires ? String(daysLeft(item.expires)) : "",
              company(item.companyId),
              item.notes,
            ]),
        ],
      },
      {
        name: "Supplier",
        rows: [
          [
            "Supplier",
            "Contact",
            "Email",
            "Phone",
            "Website",
            "Account number",
            "Address",
            "Notes",
          ],
          ...view.companies.map((item) => [
            item.name,
            item.contact,
            item.email,
            item.phone,
            item.website,
            item.account,
            item.address,
            item.notes,
          ]),
        ],
      },
    ]);
  }

  if (error && !view) return <p className="text-sm text-down">{error}</p>;
  if (!view) return <p className="text-sm text-muted">Loading…</p>;

  const limitTitle = full
    ? `The ${view.limitName} allows up to ${view.limit} certificates and licenses together.`
    : undefined;
  const vendors = [...new Set(view.licenses.map((item) => item.vendor).filter(Boolean))].sort();
  const tabs: { id: Tab; label: string; icon: typeof FileBadge; count?: number }[] = [
    { id: "certs", label: "Certificates", icon: FileBadge, count: view.certs.length },
    { id: "licenses", label: "Licenses & support", icon: ScrollText, count: view.licenses.length },
    { id: "companies", label: "Suppliers", icon: Building2, count: view.companies.length },
    { id: "alerts", label: "Alerts", icon: Bell },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ComingUp
        view={view}
        filter={filter}
        onFilter={(level) => setFilter(filter === level ? null : level)}
        onOpen={(kind, name) => {
          setTab(kind === "cert" ? "certs" : "licenses");
          setQuery(name);
        }}
      />

      {lockedIds.size > 0 ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-xs leading-relaxed text-down">
          {lockedIds.size} {lockedIds.size === 1 ? "item is" : "items are"} over the{" "}
          {view.limitName} limit of {view.limit}, so {lockedIds.size === 1 ? "it is" : "they are"}{" "}
          read-only, with no site checks and no alerts. Nothing was deleted. Renew or upgrade the
          license in Settings → License, or remove other items.
        </p>
      ) : null}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border">
          <div
            role="tablist"
            aria-label="Lists"
            onKeyDown={onTabKeys}
            className="flex max-w-full gap-1 overflow-x-auto [scrollbar-width:thin]"
          >
            {tabs.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => {
                    setTab(item.id);
                    setForm(null);
                    setNotice(null);
                  }}
                  className={cn(
                    tabClass,
                    active
                      ? "border-accent font-medium text-fg"
                      : "border-transparent text-muted hover:text-fg",
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                  {item.label}
                  {item.count !== undefined ? (
                    <span className="text-xs tabular-nums text-muted">{item.count}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {tab !== "alerts" ? (
            <div className="relative mb-2 w-full sm:w-64">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search…"
                aria-label="Search"
                className="pr-8 pl-8"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear"
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-fg"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {notice ? (
          <p
            role="status"
            className="flex items-start justify-between gap-3 rounded-md border border-up/30 bg-up/10 px-3 py-2 text-sm text-up"
          >
            {notice}
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss"
              className="text-up/80 hover:text-up"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </p>
        ) : null}

        {form?.type === "cert" ? (
          <CertForm
            key={form.item?.id ?? "new"}
            editing={form.item}
            companies={view.companies}
            onSaved={(next) => saved(next, form.item ? "Saved." : "Certificate added.")}
            onCancel={() => setForm(null)}
          />
        ) : null}
        {form?.type === "license" ? (
          <LicenseForm
            key={form.item?.id ?? "new"}
            editing={form.item}
            companies={view.companies}
            vendors={vendors}
            onSaved={(next) => saved(next, form.item ? "Saved." : "License added.")}
            onCancel={() => setForm(null)}
          />
        ) : null}
        {form?.type === "import" ? (
          <LicenseImport
            room={view.limit === null ? null : Math.max(0, view.limit - used)}
            onDone={(next, text) => saved(next, text)}
            onCancel={() => setForm(null)}
          />
        ) : null}
        {form?.type === "company" ? (
          <CompanyForm
            key={form.item?.id ?? "new"}
            editing={form.item}
            onSaved={(next) => saved(next, form.item ? "Saved." : "Supplier added.")}
            onCancel={() => setForm(null)}
          />
        ) : null}

        {tab === "certs" ? (
          <Panel
            title={
              <span className="flex items-baseline gap-2">
                Certificates
                <Usage used={used} limit={view.limit} />
              </span>
            }
            bodyClassName="p-0"
            actions={
              <>
                {canEdit && !form ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={full}
                    title={limitTitle}
                    onClick={() => setForm({ type: "cert", item: null })}
                  >
                    <Plus aria-hidden="true" />
                    Add certificate
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!used}
                  onClick={exportAll}
                >
                  <Download aria-hidden="true" />
                  Export
                </Button>
              </>
            }
          >
            {certs.length ? (
              <CertTable
                limitName={view.limitName}
                certs={certs}
                lockedIds={lockedIds}
                companies={view.companies}
                canEdit={canEdit}
                onEdit={(item) => setForm({ type: "cert", item })}
                onChanged={changed}
              />
            ) : view.certs.length ? (
              <Empty title="Nothing matches">
                Clear the search or the filter above to see all {view.certs.length}.
              </Empty>
            ) : (
              <Empty title="No certificates yet">
                Add the certificates you need to renew: type in the name and expiry, upload the
                public certificate, or let PortBee read it from the site.
              </Empty>
            )}
          </Panel>
        ) : null}

        {tab === "licenses" ? (
          <Panel
            title={
              <span className="flex items-baseline gap-2">
                Licenses & support contracts
                <Usage used={used} limit={view.limit} />
              </span>
            }
            bodyClassName="p-0"
            actions={
              <>
                {canEdit && !form ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={full}
                      title={limitTitle}
                      onClick={() => setForm({ type: "license", item: null })}
                    >
                      <Plus aria-hidden="true" />
                      Add license
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={full}
                      title={limitTitle}
                      onClick={() => setForm({ type: "import" })}
                    >
                      <FileSpreadsheet aria-hidden="true" />
                      Import
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!used}
                  onClick={exportAll}
                >
                  <Download aria-hidden="true" />
                  Export
                </Button>
              </>
            }
          >
            {licenses.length ? (
              <LicenseTable
                limitName={view.limitName}
                licenses={licenses}
                lockedIds={lockedIds}
                companies={view.companies}
                canEdit={canEdit}
                onEdit={(item) => setForm({ type: "license", item })}
                onChanged={changed}
              />
            ) : view.licenses.length ? (
              <Empty title="Nothing matches">
                Clear the search or the filter above to see all {view.licenses.length}.
              </Empty>
            ) : (
              <Empty title="No licenses yet">
                Add hardware licenses, support contracts (FortiCare, SmartNet…) and subscriptions
                one by one, or import them from Excel.
              </Empty>
            )}
          </Panel>
        ) : null}

        {tab === "companies" ? (
          <Panel
            title="Suppliers you renew with"
            bodyClassName="p-0"
            actions={
              canEdit && !form ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setForm({ type: "company", item: null })}
                >
                  <Plus aria-hidden="true" />
                  Add supplier
                </Button>
              ) : null
            }
          >
            {companies.length ? (
              <CompanyTable
                companies={companies}
                usage={usage}
                canEdit={canEdit}
                onEdit={(item) => setForm({ type: "company", item })}
                onChanged={changed}
              />
            ) : view.companies.length ? (
              <Empty title="Nothing matches">
                Clear the search to see all {view.companies.length}.
              </Empty>
            ) : (
              <Empty title="No suppliers yet">
                Add the resellers and vendors you renew with. Certificates and licenses show only
                the name; click it to see their contact details.
              </Empty>
            )}
          </Panel>
        ) : null}

        {tab === "alerts" ? (
          <AlertsPanel alerts={view.alerts} canEdit={canEdit} onChanged={changed} />
        ) : null}
      </div>
    </div>
  );
}

/** The edition's allowance. Certificates and licenses count together. */
function Usage({ used, limit }: { used: number; limit: number | null }) {
  if (limit === null) return null;
  return (
    <span className="text-xs font-normal text-muted">
      {used} of {limit} certificates and licenses
    </span>
  );
}

/** What ends soon, across certificates and licenses. */
function ComingUp({
  view,
  filter,
  onFilter,
  onOpen,
}: {
  view: RenewalsView;
  filter: Level | null;
  onFilter: (level: Level) => void;
  onOpen: (kind: "cert" | "license", name: string) => void;
}) {
  const items = [
    ...view.certs.map((item) => ({
      kind: "cert" as const,
      id: item.id,
      name: item.name,
      appliesTo: item.appliesTo,
      expires: item.expires,
      companyId: item.companyId,
    })),
    ...view.licenses.map((item) => ({
      kind: "license" as const,
      id: item.id,
      name: item.name,
      appliesTo: item.appliesTo,
      expires: item.expires,
      companyId: item.companyId,
    })),
  ]
    .map((item) => ({ ...item, days: daysLeft(item.expires) }))
    .sort((a, b) => a.days - b.days);
  const soon = items.filter((item) => item.days <= 90);
  const count = (level: Level) => items.filter((item) => within(item.expires, level)).length;
  const company = (id: string | null) => view.companies.find((item) => item.id === id);
  const [all, setAll] = useState(false);
  const shown = all ? soon : soon.slice(0, 6);

  return (
    <Panel
      title="Ending soon"
      actions={
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show only">
          {FILTERS.map((item) => {
            const n = count(item.level);
            const active = filter === item.level;
            return (
              <button
                key={item.level}
                type="button"
                aria-pressed={active}
                onClick={() => onFilter(item.level)}
                className={cn(
                  "pn-chip inline-flex h-8 items-center gap-2 rounded-md border px-2.5 text-[13px] transition-colors",
                  active
                    ? "border-accent bg-accent-soft text-fg"
                    : "border-border-strong bg-surface text-muted hover:text-fg",
                )}
                title={
                  active
                    ? "Show everything again"
                    : `Show only what ends within ${item.label.toLowerCase()}`
                }
              >
                <span
                  className={cn("size-2.5 rounded-full", LEVEL_DOT[item.level])}
                  aria-hidden="true"
                />
                {item.label}
                <span className="font-semibold tabular-nums text-fg">{n}</span>
              </button>
            );
          })}
        </div>
      }
      bodyClassName={soon.length ? "p-0" : undefined}
    >
      {soon.length ? (
        <ul className="divide-y divide-border">
          {shown.map((item) => {
            const Icon = item.kind === "cert" ? FileBadge : ScrollText;
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm"
              >
                <ExpiryBadge expires={item.expires} className="min-w-16 justify-center" />
                <button
                  type="button"
                  onClick={() => onOpen(item.kind, item.name)}
                  className="order-last flex min-w-0 basis-full items-center gap-2 text-left hover:underline sm:order-none sm:basis-0 sm:flex-1"
                >
                  <Icon
                    className="size-4 shrink-0 text-muted"
                    aria-label={item.kind === "cert" ? "Certificate" : "License"}
                  />
                  <span className="truncate font-medium text-fg">{item.name}</span>
                  {item.appliesTo ? (
                    <span className="hidden truncate text-muted sm:inline">{item.appliesTo}</span>
                  ) : null}
                </button>
                <span className="text-muted">{formatDate(item.expires)}</span>
                <span className="sm:w-40">
                  <CompanyChip company={company(item.companyId)} />
                </span>
              </li>
            );
          })}
          {soon.length > 6 ? (
            <li className="px-4 py-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAll((value) => !value)}
              >
                {all ? "Show fewer" : `Show all ${soon.length}`}
              </Button>
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="text-sm text-muted">
          {items.length
            ? "Nothing ends in the next 90 days."
            : "Certificates and licenses that end within 90 days show up here."}
        </p>
      )}
    </Panel>
  );
}
