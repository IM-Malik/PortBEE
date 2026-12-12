import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { hasRoom, lockedMessage, renewalLimitMessage, withinLimit } from "../edition.ts";
import type { Limits } from "../license/types.ts";
import { fetchSiteCertificate, parseSite, readCertificate } from "./cert.server.ts";
import { isDate, type ImportRow } from "./logic.ts";
import type { CertDetails, CertItem, LicenseItem, RenewCompany } from "./types.ts";

type Data = { certs: CertItem[]; licenses: LicenseItem[]; companies: RenewCompany[] };

const file = () => path.join(process.cwd(), "data", "renewals.json");

export async function loadRenewals(): Promise<Data> {
  try {
    const parsed = JSON.parse(await readFile(file(), "utf8")) as Partial<Data>;
    return {
      certs: Array.isArray(parsed.certs) ? parsed.certs : [],
      licenses: Array.isArray(parsed.licenses) ? parsed.licenses : [],
      companies: Array.isArray(parsed.companies) ? parsed.companies : [],
    };
  } catch {
    return { certs: [], licenses: [], companies: [] };
  }
}

export async function renewalCount(): Promise<number> {
  const data = await loadRenewals();
  return data.certs.length + data.licenses.length;
}

/**
 * The ids of the items that work with the current license: certificates first, then licenses, each
 * in the order added (see withinLimit). The rest stay saved and visible, but are read-only and get
 * no daily site check and no alerts.
 */
export function activeRenewalIds(
  data: Pick<Data, "certs" | "licenses">,
  limit: number | null,
): Set<string> {
  return new Set(withinLimit([...data.certs, ...data.licenses], limit).map((item) => item.id));
}

/** The data with only the items that work. */
export function withinRenewalLimit(data: Data, limit: number | null): Data {
  const active = activeRenewalIds(data, limit);
  return {
    ...data,
    certs: data.certs.filter((item) => active.has(item.id)),
    licenses: data.licenses.filter((item) => active.has(item.id)),
  };
}

function checkUnlocked(data: Data, id: string, name: string, limits: Limits) {
  if (!activeRenewalIds(data, limits.renewals).has(id))
    throw new Error(lockedMessage(name, limits));
}

async function save(data: Data) {
  await mkdir(path.dirname(file()), { recursive: true });
  const temp = `${file()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(data, null, 2), "utf8");
  await rename(temp, file());
}

// One change at a time, so two quick saves never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

function checkRoom(data: Data, limits: Limits) {
  if (!hasRoom(limits.renewals, data.certs.length + data.licenses.length))
    throw new Error(renewalLimitMessage(limits));
}

function companyOrNull(data: Data, id: string | null): string | null {
  return id && data.companies.some((company) => company.id === id) ? id : null;
}

// ---------- Certificates ----------

export type CertInput = {
  id?: string;
  name: string;
  appliesTo: string;
  installedOn: string;
  expires: string;
  issuer: string;
  companyId: string | null;
  notes: string;
  /** The public certificate (from an upload or a site). Its dates win over typed ones. */
  pem: string | null;
  /** host:port to re-check daily, or null. */
  site: string | null;
  /** Editing: keep the certificate already saved when no new one is given. */
  keepDetails: boolean;
};

export function saveCert(
  input: CertInput,
  limits: Limits,
): Promise<{ data: Data; item: CertItem; added: boolean }> {
  return exclusive(async () => {
    const data = await loadRenewals();
    const existing = input.id ? data.certs.find((cert) => cert.id === input.id) : undefined;
    if (input.id && !existing) throw new Error("That certificate was deleted. Reload the page.");
    if (existing) checkUnlocked(data, existing.id, existing.name, limits);
    else checkRoom(data, limits);
    let details: CertDetails | null = existing && input.keepDetails ? existing.details : null;
    if (input.pem) details = readCertificate(Buffer.from(input.pem, "utf8")).details;
    const site = input.site ? parseSite(input.site) : null;
    // From a file or a site the certificate's own date counts; typed in, it can be "never expires" ("").
    const expires = details?.expires ?? input.expires;
    if (expires && !isDate(expires))
      throw new Error("Pick the date the certificate expires, or tick Never expires.");
    const item: CertItem = {
      id: existing?.id ?? randomUUID(),
      name: input.name || details?.commonName || "Certificate",
      appliesTo: input.appliesTo,
      installedOn: input.installedOn,
      expires,
      issuer: details?.issuer ?? input.issuer,
      companyId: companyOrNull(data, input.companyId),
      notes: input.notes,
      details,
      site,
      lastCheck:
        site &&
        existing?.site &&
        existing.site.host === site.host &&
        existing.site.port === site.port
          ? existing.lastCheck
          : null,
      updated: new Date().toISOString(),
    };
    if (site && input.pem && !item.lastCheck)
      item.lastCheck = { at: item.updated, ok: true, message: null };
    data.certs = existing
      ? data.certs.map((cert) => (cert.id === item.id ? item : cert))
      : [...data.certs, item];
    await save(data);
    return { data, item, added: !existing };
  });
}

export function removeCert(id: string): Promise<{ data: Data; removed: CertItem | null }> {
  return exclusive(async () => {
    const data = await loadRenewals();
    const removed = data.certs.find((cert) => cert.id === id) ?? null;
    data.certs = data.certs.filter((cert) => cert.id !== id);
    await save(data);
    return { data, removed };
  });
}

/**
 * Reads a saved certificate's site again and updates it. A renewed certificate shows up with its
 * new date. A failed check keeps the old details and records why.
 */
export async function recheckCert(
  id: string,
  limits: Limits,
): Promise<{ data: Data; item: CertItem; changed: boolean }> {
  const saved = await loadRenewals();
  const before = saved.certs.find((cert) => cert.id === id);
  if (!before?.site) throw new Error("This certificate has no site to check.");
  checkUnlocked(saved, before.id, before.name, limits);
  const at = new Date().toISOString();
  let result: Awaited<ReturnType<typeof fetchSiteCertificate>> | null = null;
  let failure: string | null = null;
  try {
    result = await fetchSiteCertificate(before.site.host, before.site.port);
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  return exclusive(async () => {
    const data = await loadRenewals();
    const current = data.certs.find((cert) => cert.id === id);
    if (!current) throw new Error("That certificate was deleted.");
    let changed = false;
    if (result) {
      changed = current.details?.fingerprint !== result.details.fingerprint;
      current.details = result.details;
      current.expires = result.details.expires;
      current.issuer = result.details.issuer;
      current.lastCheck = { at, ok: true, message: result.problem };
    } else {
      current.lastCheck = { at, ok: false, message: failure };
    }
    await save(data);
    return { data, item: current, changed };
  });
}

// ---------- Licenses ----------

export type LicenseInput = Omit<LicenseItem, "id" | "updated"> & { id?: string };

function cleanLicense(input: LicenseInput) {
  if (!input.name) throw new Error("Type the product or service name.");
  if (input.expires && !isDate(input.expires))
    throw new Error("Pick the end date, or tick Never expires.");
  if (input.starts && !isDate(input.starts)) throw new Error("The start date isn't a valid date.");
  if (input.starts && input.expires && input.starts > input.expires)
    throw new Error("The start date is after the end date.");
}

export function saveLicense(
  input: LicenseInput,
  limits: Limits,
): Promise<{ data: Data; item: LicenseItem; added: boolean }> {
  return exclusive(async () => {
    cleanLicense(input);
    const data = await loadRenewals();
    const existing = input.id ? data.licenses.find((item) => item.id === input.id) : undefined;
    if (input.id && !existing) throw new Error("That license was deleted. Reload the page.");
    if (existing) checkUnlocked(data, existing.id, existing.name, limits);
    else checkRoom(data, limits);
    const item: LicenseItem = {
      ...input,
      id: existing?.id ?? randomUUID(),
      companyId: companyOrNull(data, input.companyId),
      updated: new Date().toISOString(),
    };
    data.licenses = existing
      ? data.licenses.map((row) => (row.id === item.id ? item : row))
      : [...data.licenses, item];
    await save(data);
    return { data, item, added: !existing };
  });
}

export function removeLicense(id: string): Promise<{ data: Data; removed: LicenseItem | null }> {
  return exclusive(async () => {
    const data = await loadRenewals();
    const removed = data.licenses.find((item) => item.id === id) ?? null;
    data.licenses = data.licenses.filter((item) => item.id !== id);
    await save(data);
    return { data, removed };
  });
}

/**
 * Adds licenses from a spreadsheet. Rows with a problem are skipped. A "Renew with" name that
 * matches a company (ignoring case) links to it; a new name adds the company.
 */
export function importLicenses(
  rows: ImportRow[],
  limits: Limits,
): Promise<{
  data: Data;
  added: number;
  skipped: { line: number; reason: string }[];
  newCompanies: number;
}> {
  return exclusive(async () => {
    const data = await loadRenewals();
    const skipped: { line: number; reason: string }[] = [];
    let added = 0;
    let newCompanies = 0;
    const now = new Date().toISOString();
    for (const row of rows) {
      if (row.problem) {
        skipped.push({ line: row.line, reason: row.problem });
        continue;
      }
      if (limits.renewals !== null && data.certs.length + data.licenses.length >= limits.renewals) {
        skipped.push({
          line: row.line,
          reason: `Over the ${limits.name} limit of ${limits.renewals}`,
        });
        continue;
      }
      const { company, ...fields } = row.item;
      try {
        cleanLicense({ ...fields, companyId: null });
      } catch (err) {
        skipped.push({
          line: row.line,
          reason: err instanceof Error ? err.message : "Can't use this row",
        });
        continue;
      }
      let companyId: string | null = null;
      if (company) {
        let match = data.companies.find(
          (item) => item.name.trim().toLowerCase() === company.trim().toLowerCase(),
        );
        if (!match) {
          match = blankCompany(company, now);
          data.companies.push(match);
          newCompanies++;
        }
        companyId = match.id;
      }
      data.licenses.push({ ...fields, id: randomUUID(), companyId, updated: now });
      added++;
    }
    if (added || newCompanies) await save(data);
    return { data, added, skipped, newCompanies };
  });
}

// ---------- Companies ----------

export type CompanyInput = Omit<RenewCompany, "id" | "updated"> & { id?: string };

function blankCompany(name: string, now: string): RenewCompany {
  return {
    id: randomUUID(),
    name,
    contact: "",
    email: "",
    phone: "",
    website: "",
    account: "",
    address: "",
    notes: "",
    updated: now,
  };
}

export function saveCompany(input: CompanyInput): Promise<{ data: Data; item: RenewCompany }> {
  return exclusive(async () => {
    if (!input.name) throw new Error("Type the supplier name.");
    const data = await loadRenewals();
    const existing = input.id ? data.companies.find((item) => item.id === input.id) : undefined;
    if (input.id && !existing) throw new Error("That supplier was deleted. Reload the page.");
    const clash = data.companies.find(
      (item) =>
        item.id !== existing?.id &&
        item.name.trim().toLowerCase() === input.name.trim().toLowerCase(),
    );
    if (clash) throw new Error(`"${clash.name}" is already in the list.`);
    const item: RenewCompany = {
      ...input,
      id: existing?.id ?? randomUUID(),
      updated: new Date().toISOString(),
    };
    data.companies = existing
      ? data.companies.map((row) => (row.id === item.id ? item : row))
      : [...data.companies, item];
    await save(data);
    return { data, item };
  });
}

/** Removes a company. Certificates and licenses that pointed at it keep everything else. */
export function removeCompany(id: string): Promise<{ data: Data; removed: RenewCompany | null }> {
  return exclusive(async () => {
    const data = await loadRenewals();
    const removed = data.companies.find((item) => item.id === id) ?? null;
    data.companies = data.companies.filter((item) => item.id !== id);
    data.certs = data.certs.map((item) =>
      item.companyId === id ? { ...item, companyId: null } : item,
    );
    data.licenses = data.licenses.map((item) =>
      item.companyId === id ? { ...item, companyId: null } : item,
    );
    await save(data);
    return { data, removed };
  });
}
