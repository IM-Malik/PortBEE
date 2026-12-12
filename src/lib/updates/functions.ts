import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Offer } from "./offers";
import type { UpdateEntry } from "./updater.server";

/** What Settings → Updates shows (Updates & restart: View to look, Admin to install or go back). */
export type UpdatesView = {
  version: string;
  build: { state: string; released: string | null };
  updatable: boolean;
  reason: string | null;
  restartsItself: boolean;
  /** In the Docker image: its name (updates are done by running a newer image). */
  docker: string | null;
  previous: { version: string; hasData: boolean } | null;
  history: UpdateEntry[];
};

/** An update file, checked: what it is, and what installing it would mean here. */
export type Inspected = {
  version: string;
  released: string;
  line: "all" | "licensed";
  /** Older than, or the same as, the version running now. */
  notNewer: boolean;
  /** A paid license here that doesn't cover this version (its Community limits would apply). */
  outsideLicense: string | null;
  notes: string | null;
};

async function view(): Promise<UpdatesView> {
  const { installation, previousVersion, updateHistory } = await import("./updater.server");
  const { buildStatus } = await import("../license/official.server");
  const here = installation();
  const build = buildStatus();
  const previous = previousVersion();
  const { existsSync } = await import("node:fs");
  const path = await import("node:path");
  return {
    version: here.version,
    build: { state: build.state, released: build.state === "official" ? build.released : null },
    updatable: here.updatable,
    reason: here.reason,
    restartsItself: here.restartsItself,
    docker: here.docker,
    previous: previous
      ? {
          version: previous.version,
          hasData: Boolean(
            previous.dataCopy && existsSync(path.join(process.cwd(), previous.dataCopy)),
          ),
        }
      : null,
    history: updateHistory().slice(0, 10),
  };
}

/** The paid license here (active or ending soon), for the maintenance window. */
async function paidLicense(): Promise<{ expires: string } | null> {
  const { readLicenseFile } = await import("../license/store.server");
  const license = await readLicenseFile();
  return license && !license.dev ? { expires: license.expires } : null;
}

async function inspect(file: string): Promise<Inspected> {
  return (await inspectChecked(file)).info;
}

/** What an update file is, and the unpacked, checked copy itself (so installing doesn't unpack it again, E-10). */
async function inspectChecked(file: string) {
  const { checkUpdateFile, installation } = await import("./updater.server");
  const { compareVersions } = await import("../../../scripts/release/changelog.mjs");
  const checked = await checkUpdateFile(file);
  const license = await paidLicense();
  const { covers } = await import("./offers");
  let notes: string | null = null;
  try {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const { readChangelog } = await import("../../../scripts/release/changelog.mjs");
    notes =
      readChangelog(readFileSync(path.join(checked.staging, "CHANGELOG.md"), "utf8")).find(
        (entry) => entry.version === checked.version,
      )?.notes ?? null;
  } catch {
    // No notes in the file.
  }
  const info: Inspected = {
    version: checked.version,
    released: checked.released,
    line: checked.line,
    notNewer: compareVersions(checked.version, installation().version) <= 0,
    outsideLicense:
      license && !covers(license.expires, checked.released)
        ? `Your license covers versions released until ${license.expires}; ${checked.version} came out on ${checked.released}. After installing it, the Community limits apply until the license is renewed (or you go back).`
        : null,
    notes,
  };
  return { info, checked };
}

export const getUpdates = createServerFn({ method: "GET" }).handler(
  async (): Promise<UpdatesView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("updates", "view");
    return view();
  },
);

/** Asks the releases page what's new. Sends nothing about this installation. */
export const checkForUpdates = createServerFn({ method: "POST" }).handler(
  async (): Promise<{ offers: Offer[]; error: string | null; checkedAt: string }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("updates", "view");
    const { UPDATES_URL } = await import("../edition");
    const { offersFor, readReleases } = await import("./offers");
    const { installation } = await import("./updater.server");
    const checkedAt = new Date().toISOString();
    try {
      const res = await fetch(process.env.PORTBEE_UPDATES_URL ?? UPDATES_URL, {
        signal: AbortSignal.timeout(15_000),
        headers: { accept: "application/json" },
      });
      if (!res.ok) throw new Error(`the releases page answered ${res.status}`);
      const releases = readReleases(await res.json());
      return {
        offers: offersFor(installation().version, releases, await paidLicense()),
        error: null,
        checkedAt,
      };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      return {
        offers: [],
        error: `Could not reach the releases page (${why}). On a server without internet, download the update file on your computer and use Upload update file.`,
        checkedAt,
      };
    }
  },
);

/** Downloads a release listed on the releases page, checks it, and says what it is (installs nothing). */
export const downloadUpdate = createServerFn({ method: "POST" })
  .validator(z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) }))
  .handler(async ({ data }): Promise<Inspected> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("updates", "manage");
    const { UPDATES_URL } = await import("../edition");
    const { readReleases } = await import("./offers");
    const list = await fetch(process.env.PORTBEE_UPDATES_URL ?? UPDATES_URL, {
      signal: AbortSignal.timeout(15_000),
    }).then((res) => res.json());
    const release = readReleases(list).find((item) => item.version === data.version);
    if (!release) throw new Error(`${data.version} is not on the releases page.`);
    if (!/^https:\/\//.test(release.url) && !process.env.PORTBEE_UPDATES_URL)
      throw new Error("The release's address isn't https.");
    const res = await fetch(release.url, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok || !res.body)
      throw new Error(
        `The download failed (${res.status}). Try again, or upload the file instead.`,
      );
    // Written to disk as it arrives, checked against the size limit and the checksum on the way (E-11).
    const { saveIncomingStream } = await import("./updater.server");
    return inspect(await saveIncomingStream(res.body, release.sha256));
  });

/** After an upload (see routes/api/update-file): checks the file and says what it is. */
export const inspectUploadedUpdate = createServerFn({ method: "POST" }).handler(
  async (): Promise<Inspected> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("updates", "manage");
    const path = await import("node:path");
    const { existsSync } = await import("node:fs");
    const file = path.join(process.cwd(), "updates", "incoming", "update.tar.gz");
    if (!existsSync(file)) throw new Error("No update file was uploaded.");
    return inspect(file);
  },
);

/**
 * Once the program files are swapped, this (old) server can't load any part of itself it hasn't
 * loaded yet: those files now belong to the new version. So everything the last steps need is
 * loaded first, the last steps are few, and PortBee restarts whatever happens after the swap.
 */
async function preload() {
  const updater = await import("./updater.server");
  const { audit } = await import("../audit/log.server");
  return { updater, audit };
}

/** Installs the update file just checked (checked again first), then restarts. */
export const installUpdate = createServerFn({ method: "POST" })
  .validator(z.object({ confirmed: z.boolean() }))
  .handler(
    async ({
      data,
    }): Promise<{ view: UpdatesView | null; restarting: boolean; installed: string }> => {
      const { requireArea } = await import("../gate/session.server");
      const me = await requireArea("updates", "manage");
      const path = await import("node:path");
      const file = path.join(process.cwd(), "updates", "incoming", "update.tar.gz");
      // Unpacked and checked once, here, right before installing (E-10).
      const { info, checked } = await inspectChecked(file);
      if ((info.outsideLicense || info.notNewer) && !data.confirmed)
        throw new Error("Confirm first.");
      const { updater, audit } = await preload();
      const restarting = updater.installation().restartsItself;
      const shown = restarting ? null : await view();
      const entry = await updater.installChecked(checked, me);
      try {
        await audit(
          "update.install",
          `${entry.from} → ${entry.to}${entry.dataCopy ? `; data copied to ${entry.dataCopy}` : ""}`,
        );
      } finally {
        if (restarting) updater.restartSoon();
      }
      return { view: shown, restarting, installed: entry.to };
    },
  );

/** Goes back to the version before the last update (and, if asked, its data), then restarts. */
export const goBackVersion = createServerFn({ method: "POST" })
  .validator(z.object({ restoreData: z.boolean() }))
  .handler(
    async ({ data }): Promise<{ view: UpdatesView | null; restarting: boolean; now: string }> => {
      const { requireArea } = await import("../gate/session.server");
      const me = await requireArea("updates", "manage");
      // Putting back the data replaces accounts, roles, sign-in settings and the license as they
      // were: owner-level, so admins can go back a version but not bring back the old data.
      if (data.restoreData) {
        const { requireOwner } = await import("../gate/session.server");
        await requireOwner("put back the data from before the update");
      }
      const { updater, audit } = await preload();
      const restarting = updater.installation().restartsItself;
      const shown = restarting ? null : await view();
      const entry = await updater.goBack(me, data.restoreData);
      try {
        await audit(
          "update.back",
          `${entry.from} → ${entry.to}${data.restoreData ? ", with the data from before the update" : ""}`,
        );
      } finally {
        if (restarting) updater.restartSoon();
      }
      return { view: shown, restarting, now: entry.to };
    },
  );
