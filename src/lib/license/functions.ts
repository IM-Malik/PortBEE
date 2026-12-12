import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { LicenseChange, LicenseInfo } from "./types";

async function info(): Promise<LicenseInfo> {
  const { featuresFor, getLicenseStatus, limitsFor } = await import("./store.server");
  const { loadInventory } = await import("../devices/store.server");
  const { loadNets } = await import("../ipam/store.server");
  const { renewalCount } = await import("../renewals/store.server");
  const { buttonCount } = await import("../buttons/store.server");
  const status = await getLicenseStatus();
  const { installId } = await import("./install.server");
  const { buildStatus } = await import("./official.server");
  const { currentAccount } = await import("../gate/session.server");
  const build = buildStatus();
  const account = await currentAccount();
  const admin = account?.role === "owner" || account?.role === "admin";
  return {
    build:
      build.state === "unofficial"
        ? (status.state === "active" || status.state === "expiring") && status.license.dev
          ? { state: "developer", reason: build.reason }
          : { ...build, changed: admin ? build.changed.slice(0, 20) : [] }
        : build,
    status,
    installId: await installId(),
    limits: limitsFor(status),
    features: featuresFor(status),
    usage: {
      switches: (await loadInventory()).devices.length,
      subnets: (await loadNets()).length,
      renewals: await renewalCount(),
      buttons: await buttonCount(),
    },
  };
}

export const getLicense = createServerFn({ method: "GET" }).handler(
  async (): Promise<LicenseInfo> => {
    const { requireUser } = await import("../gate/session.server");
    await requireUser();
    return info();
  },
);

/**
 * The owner says this server's clock is right now (L-1): after the clock was wrong in the future
 * for a while, license dates would otherwise count from that future time. Recorded in the audit log.
 */
export const trustServerClock = createServerFn({ method: "POST" }).handler(
  async (): Promise<LicenseInfo> => {
    const { requireOwner } = await import("../gate/session.server");
    await requireOwner();
    const { trustClockNow } = await import("./clock.server");
    const { was, now } = await trustClockNow();
    const { audit } = await import("../audit/log.server");
    await audit(
      "license.clock",
      `The server's clock is right: ${now}${was ? ` (the latest time seen was ${was})` : ""}`,
    );
    return info();
  },
);

/** The key in use, for the owner to send with a renewal or upgrade request. */
export const getLicenseKey = createServerFn({ method: "GET" }).handler(
  async (): Promise<string | null> => {
    const { requireOwner } = await import("../gate/session.server");
    await requireOwner();
    const { readLicenseKey } = await import("./store.server");
    return readLicenseKey();
  },
);

/** What a pasted key would change. Nothing is saved. */
export const checkLicenseKey = createServerFn({ method: "POST" })
  .validator(z.object({ key: z.string().trim().min(10).max(4000) }))
  .handler(async ({ data }): Promise<LicenseChange> => {
    const { requireOwner } = await import("../gate/session.server");
    await requireOwner();
    const { previewLicense } = await import("./store.server");
    return previewLicense(data.key);
  });

export const activateLicense = createServerFn({ method: "POST" })
  .validator(
    z.object({ key: z.string().trim().min(10).max(4000), confirmed: z.boolean().default(false) }),
  )
  .handler(async ({ data }): Promise<LicenseInfo> => {
    const { requireOwner } = await import("../gate/session.server");
    await requireOwner();
    const { installLicense, previewLicense } = await import("./store.server");
    const change = await previewLicense(data.key);
    const status = await installLicense(data.key, new Date(), data.confirmed);
    if (status.state === "active" || status.state === "expiring") {
      const { audit } = await import("../audit/log.server");
      const l = status.license;
      // The row already says "Activated license"; only a renewal or a change of plan adds to it.
      const what = {
        new: "",
        renewal: "Renewal · ",
        upgrade: "Upgrade · ",
        downgrade: "Downgrade · ",
        same: "",
        change: "Replaced · ",
      }[change.kind];
      const plan = l.plan.charAt(0).toUpperCase() + l.plan.slice(1);
      await audit(
        "license.activate",
        `${what}${plan} · ${l.customer} · until ${l.expires} · id ${l.id}${change.current ? ` · was ${change.current.plan} until ${change.current.expires}` : ""}`,
      );
    }
    return info();
  });

export const deactivateLicense = createServerFn({ method: "POST" }).handler(
  async (): Promise<LicenseInfo> => {
    const { requireOwner } = await import("../gate/session.server");
    await requireOwner();
    // Logged first: once the license is gone, the audit log is no longer on.
    const { audit } = await import("../audit/log.server");
    await audit("license.remove");
    const { removeLicense } = await import("./store.server");
    await removeLicense();
    return info();
  },
);
