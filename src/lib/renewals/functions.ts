import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { RenewalNotice } from "./logic";
import type { CertDetails, RenewalsView } from "./types";

const text = (max: number) => z.string().trim().max(max);
const date = z
  .string()
  .trim()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Use a full date");
const id = z.string().min(1).max(60);

async function view(): Promise<RenewalsView> {
  const { loadRenewals } = await import("./store.server");
  const { alertInfo } = await import("./alerts.server");
  const { currentLimits } = await import("../license/store.server");
  const limits = await currentLimits();
  return {
    ...(await loadRenewals()),
    limit: limits.renewals,
    limitName: limits.name,
    alerts: await alertInfo(),
  };
}

async function log(action: string, detail: string) {
  const { audit } = await import("../audit/log.server");
  await audit(action, detail);
}

export const getRenewals = createServerFn({ method: "GET" }).handler(
  async (): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "view");
    return view();
  },
);

// ---------- Reading a certificate (nothing is saved) ----------

/** Reads an uploaded public certificate. A file with a private key in it is refused. */
export const readCertFile = createServerFn({ method: "POST" })
  .validator(z.object({ base64: z.string().min(1).max(400_000) }))
  .handler(async ({ data }): Promise<{ details: CertDetails; others: number }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { readCertificate } = await import("./cert.server");
    return readCertificate(Buffer.from(data.base64, "base64"));
  });

export const readSiteCert = createServerFn({ method: "POST" })
  .validator(z.object({ site: text(300).min(1) }))
  .handler(
    async ({
      data,
    }): Promise<{
      details: CertDetails;
      trusted: boolean;
      problem: string | null;
      site: string;
    }> => {
      const { requireArea } = await import("../gate/session.server");
      await requireArea("renewals", "manage");
      const { fetchSiteCertificate, parseSite } = await import("./cert.server");
      const { host, port } = parseSite(data.site);
      const result = await fetchSiteCertificate(host, port);
      return { ...result, site: `${host}:${port}` };
    },
  );

// ---------- Certificates ----------

const certSchema = z.object({
  id: id.optional(),
  name: text(160),
  appliesTo: text(300),
  installedOn: text(300),
  expires: date,
  issuer: text(200),
  companyId: id.nullable(),
  notes: text(2000),
  pem: z.string().max(20_000).nullable(),
  site: text(300).nullable(),
  keepDetails: z.boolean(),
});

export const saveCertificate = createServerFn({ method: "POST" })
  .validator(certSchema)
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { saveCert } = await import("./store.server");
    const { currentLimits } = await import("../license/store.server");
    const { item, added } = await saveCert(data, await currentLimits());
    await log(
      added ? "renewals.cert.add" : "renewals.cert.edit",
      `${item.name}${item.appliesTo ? ` · ${item.appliesTo}` : ""} · ends ${item.expires}`,
    );
    return view();
  });

export const deleteCertificate = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { removeCert } = await import("./store.server");
    const { removed } = await removeCert(data.id);
    if (removed) await log("renewals.cert.remove", removed.name);
    return view();
  });

export const recheckCertificate = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "use");
    const { recheckCert } = await import("./store.server");
    const { currentLimits } = await import("../license/store.server");
    const { item, changed } = await recheckCert(data.id, await currentLimits());
    if (changed)
      await log(
        "renewals.cert.renewed",
        `${item.name}: the site now shows a certificate ending ${item.expires}`,
      );
    return view();
  });

// ---------- Licenses ----------

const kind = z.enum(["hardware", "support", "subscription", "software"]);

const licenseSchema = z.object({
  id: id.optional(),
  name: text(160),
  kind,
  vendor: text(80),
  appliesTo: text(300),
  serial: text(600),
  contract: text(120),
  quantity: text(40),
  starts: date,
  expires: date,
  companyId: id.nullable(),
  notes: text(2000),
});

export const saveLicenseItem = createServerFn({ method: "POST" })
  .validator(licenseSchema)
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { saveLicense } = await import("./store.server");
    const { currentLimits } = await import("../license/store.server");
    const { item, added } = await saveLicense(data, await currentLimits());
    await log(
      added ? "renewals.license.add" : "renewals.license.edit",
      `${item.name}${item.appliesTo ? ` · ${item.appliesTo}` : ""} · ends ${item.expires}`,
    );
    return view();
  });

export const deleteLicenseItem = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { removeLicense } = await import("./store.server");
    const { removed } = await removeLicense(data.id);
    if (removed) await log("renewals.license.remove", removed.name);
    return view();
  });

const importSchema = z.object({
  rows: z
    .array(
      z.object({
        line: z.number().int().min(1),
        problem: z.string().max(300).nullable(),
        item: z.object({
          name: text(160),
          kind,
          vendor: text(80),
          appliesTo: text(300),
          serial: text(600),
          contract: text(120),
          quantity: text(40),
          starts: date,
          expires: date,
          notes: text(2000),
          company: text(160),
        }),
      }),
    )
    .max(2000),
});

export const importLicenseRows = createServerFn({ method: "POST" })
  .validator(importSchema)
  .handler(
    async ({
      data,
    }): Promise<{
      view: RenewalsView;
      added: number;
      skipped: { line: number; reason: string }[];
      newCompanies: number;
    }> => {
      const { requireArea } = await import("../gate/session.server");
      await requireArea("renewals", "manage");
      const { importLicenses } = await import("./store.server");
      const { currentLimits } = await import("../license/store.server");
      const result = await importLicenses(data.rows, await currentLimits());
      if (result.added)
        await log(
          "renewals.import",
          `${result.added} licenses${result.skipped.length ? `, ${result.skipped.length} rows skipped` : ""}`,
        );
      return {
        view: await view(),
        added: result.added,
        skipped: result.skipped,
        newCompanies: result.newCompanies,
      };
    },
  );

// ---------- Companies ----------

const companySchema = z.object({
  id: id.optional(),
  name: text(160),
  contact: text(160),
  email: text(200),
  phone: text(80),
  website: text(300),
  account: text(120),
  address: text(600),
  notes: text(2000),
});

export const saveRenewCompany = createServerFn({ method: "POST" })
  .validator(companySchema)
  .handler(async ({ data }): Promise<{ view: RenewalsView; id: string }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { saveCompany } = await import("./store.server");
    const { item } = await saveCompany(data);
    await log("renewals.company", `${data.id ? "Edited" : "Added"} ${item.name}`);
    return { view: await view(), id: item.id };
  });

export const deleteRenewCompany = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { removeCompany } = await import("./store.server");
    const { removed } = await removeCompany(data.id);
    if (removed) await log("renewals.company", `Removed ${removed.name}`);
    return view();
  });

// ---------- Teams / Slack ----------

async function requireAlerts() {
  const { requireFeature } = await import("../license/store.server");
  const { FEATURES } = await import("../edition");
  await requireFeature(FEATURES.alerts, "Teams and Slack alerts");
}

export const setRenewalWebhook = createServerFn({ method: "POST" })
  .validator(z.object({ url: z.string().trim().max(2000).nullable() }))
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    // Turning alerts off always works; saving an address needs a license that includes them.
    if (data.url) await requireAlerts();
    const { setWebhook } = await import("./alerts.server");
    const info = await setWebhook(data.url || null);
    await log(
      "renewals.alerts",
      info.configured ? `Alerts go to ${info.host}` : "Alerts turned off",
    );
    return view();
  });

export const testRenewalWebhook = createServerFn({ method: "POST" }).handler(
  async (): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    await requireAlerts();
    const { sendTest } = await import("./alerts.server");
    await sendTest();
    return view();
  },
);

/**
 * The banner at the top of every page: how many certificates and licenses have ended or end soon.
 * Everyone signed in gets the counts; only people who can see Certs & Licenses get the names.
 * Items over the license limit are left out, as for the other alerts.
 */
export const getRenewalNotice = createServerFn({ method: "GET" }).handler(
  async (): Promise<(RenewalNotice & { canOpen: boolean }) | null> => {
    const { currentAccount, requireUser } = await import("../gate/session.server");
    await requireUser();
    const account = await currentAccount();
    const { allows } = await import("../users/permissions");
    const { loadRenewals, withinRenewalLimit } = await import("./store.server");
    const { bannerSettings } = await import("./alerts.server");
    const { currentLimits } = await import("../license/store.server");
    const { renewalNotice } = await import("./logic");
    const data = withinRenewalLimit(await loadRenewals(), (await currentLimits()).renewals);
    const notice = renewalNotice(data.certs, data.licenses, await bannerSettings());
    if (!notice) return null;
    const canOpen = Boolean(account && allows(account.permissions, "renewals", "view"));
    // Names and dates never leave the server for people without access.
    return { ...notice, items: canOpen ? notice.items : [], canOpen };
  },
);

/** Turns the website banner on or off, and how far ahead it looks. */
export const setRenewalBanner = createServerFn({ method: "POST" })
  .validator(z.object({ on: z.boolean(), days: z.number().int() }))
  .handler(async ({ data }): Promise<RenewalsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("renewals", "manage");
    const { setBannerSettings } = await import("./alerts.server");
    const saved = await setBannerSettings(data);
    await log(
      "renewals.alerts",
      saved.on
        ? `PortBee banner for what ends within ${saved.days} days`
        : "PortBee banner turned off",
    );
    return view();
  });
