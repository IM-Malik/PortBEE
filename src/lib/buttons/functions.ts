import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { StoredButton } from "./store.server";
import type { Button, ButtonRun, ButtonsView } from "./types";

/**
 * What `me` may do with buttons: their role and its permissions, the roles' names, and how buttons
 * they may not run are shown. The rules themselves are in access.ts.
 */
async function accessOf(me: string) {
  const { roleFor } = await import("../gate/session.server");
  const { permissionsOf, loadRoles } = await import("../users/roles.server");
  const { loadNoAccess } = await import("./store.server");
  const { canRunButton, cleanRoles, visibility, runnersText } = await import("./access");
  const role = (await roleFor(me)) ?? "";
  const permissions = await permissionsOf(role);
  const custom = await loadRoles();
  const names = new Map<string, string>([
    ["viewer", "Read-only"],
    ...custom.map((item): [string, string] => [item.id, item.name]),
  ]);
  const mode = await loadNoAccess();
  /** The names of the roles on a button's list that still exist. */
  const runners = (button: Pick<StoredButton, "roles">) =>
    cleanRoles(button.roles)
      .map((id) => names.get(id))
      .filter((name): name is string => Boolean(name));
  return {
    role,
    permissions,
    custom,
    mode,
    runners,
    // Backup job buttons follow Config Backups, whose permission is checked when the job runs.
    canRun: (button: StoredButton) =>
      button.backupJobId ? true : canRunButton(role, permissions, button.roles),
    sees: (button: StoredButton) =>
      button.backupJobId ? "full" : visibility(role, permissions, button.roles, mode),
    /** The refusal for someone the button's list leaves out. */
    refusal: (button: StoredButton) =>
      `Only ${runnersText(runners(button))} can run "${button.name}". Ask an admin if you need to.`,
  };
}

/** For anything that shows a button's devices, commands or runs: refused when `me` only sees its name. */
async function requireFullView(me: string, buttonId: string): Promise<void> {
  const { loadButtons } = await import("./store.server");
  const button = (await loadButtons()).find((item) => item.id === buttonId);
  if (!button) return;
  const access = await accessOf(me);
  if (access.sees(button) !== "full") throw new Error(access.refusal(button));
}

/** The buttons as `me` sees them: with the device login a click by `me` would use. */
async function view(me: string): Promise<ButtonsView> {
  const { loadButtons, publicButton } = await import("./store.server");
  const { currentLimits, hasFeature } = await import("../license/store.server");
  const { coverageFor } = await import("../devices/logins.server");
  const { FEATURES } = await import("../edition");
  const { allows, VIEWER_PERMISSIONS } = await import("../users/permissions");
  const limits = await currentLimits();
  const access = await accessOf(me);
  const coverage = await coverageFor(me);
  // Which login a click uses for `me`: one username when every device has the same one,
  // "device logins" when they differ, or null when a device has none (the card then asks).
  const loginText = (ips: string[]): string | null => {
    const used = ips.map((ip) => coverage[ip]);
    if (!used.length || used.some((login) => !login)) return null;
    const names = new Set(used.map((login) => login!.username));
    return names.size === 1 ? [...names][0] : "device logins";
  };
  const stored = await loadButtons();
  const buttons: Button[] = [];
  for (const [position, item] of stored.entries()) {
    const sees = access.sees(item);
    if (sees === "hidden") continue;
    const runners = access.runners(item);
    const canRun = access.canRun(item);
    if (sees === "limited") {
      // Only its name and who can run it: nothing about what it does or where.
      buttons.push({
        id: item.id,
        name: item.name,
        devices: [],
        commands: [],
        login: { mode: "ask" },
        createdBy: null,
        updated: item.updated,
        lastRun: null,
        position,
        canRun: false,
        access: "limited",
        runners,
      });
      continue;
    }
    const button = await publicButton(item);
    buttons.push({
      ...button,
      roles: button.roles ?? [],
      myLogin: loginText(button.devices.map((device) => device.ip)),
      position,
      canRun,
      access: "full",
      runners,
    });
  }
  // Buttons made for a Config Backups job show that job as it is now.
  if (buttons.some((button) => button.backupJobId)) {
    const { loadJobs, jobLockReason } = await import("../backups/saved-jobs.server");
    const jobs = await loadJobs();
    for (const button of buttons) {
      if (!button.backupJobId) continue;
      const job = jobs.find((item) => item.id === button.backupJobId);
      button.backupJob = job
        ? {
            name: job.name,
            devices: job.devices === "all" ? "all" : job.devices.length,
            login: job.login,
            lastRun: job.lastRun,
            locked: jobLockReason(jobs, job.id, limits),
          }
        : null;
    }
  }
  const manager = allows(access.permissions, "buttons", "manage");
  return {
    buttons,
    limit: limits.buttons,
    deviceLimit: limits.buttonDevices,
    limitName: limits.name,
    noAccess: access.mode,
    rolesOn: await hasFeature(FEATURES.roles),
    roleChoices: manager
      ? [
          {
            id: "viewer",
            name: "Read-only",
            canUse: allows(VIEWER_PERMISSIONS, "buttons", "use"),
          },
          ...access.custom.map((role) => ({
            id: role.id,
            name: role.name,
            canUse: allows(role.permissions, "buttons", "use"),
          })),
        ]
      : [],
  };
}

export const getButtons = createServerFn({ method: "GET" }).handler(
  async (): Promise<ButtonsView> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "view");
    return view(me);
  },
);

const deviceSchema = z.object({ name: z.string().max(80), ip: z.string().trim().min(1).max(64) });

const saveSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().max(80),
  devices: z.array(deviceSchema).max(1000),
  commands: z.array(z.string().max(600)).max(200),
  /** Advanced settings: seconds each command may take (30, 60, 120, 300 or 600). */
  commandWait: z.number().int().min(1).max(600).nullable().optional(),
  /** Shown next to "Run these?" when the button is run. */
  note: z.string().max(2000).nullable().optional(),
  /** Who can run it: "viewer" or custom role ids. Empty: everyone Settings → Roles allows. */
  roles: z.array(z.string().max(64)).max(60).optional(),
  login: z.discriminatedUnion("mode", [
    z.object({
      mode: z.literal("saved"),
      username: z.string().max(80),
      password: z.string().max(200),
    }),
    z.object({
      mode: z.literal("ask"),
      mine: z
        .object({ username: z.string().max(80), password: z.string().max(200) })
        .nullable()
        .optional(),
    }),
  ]),
});

export const saveButton = createServerFn({ method: "POST" })
  .validator(saveSchema)
  .handler(async ({ data }): Promise<ButtonsView> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "manage");
    const { loadButtons, saveButton: save } = await import("./store.server");
    const { currentLimits } = await import("../license/store.server");
    const before = data.id ? (await loadButtons()).find((item) => item.id === data.id) : undefined;
    if (data.commandWait && data.commandWait !== 120 && data.commandWait !== before?.commandWait) {
      const { requireFeature } = await import("../license/store.server");
      const { FEATURES } = await import("../edition");
      await requireFeature(FEATURES.advanced, "Changing how long each command may take");
    }
    // Who can run it. Left out (an older page): kept as it was. Only roles that exist can be
    // picked; adding one needs Pro or Enterprise, while taking roles off always works, so a button
    // can be opened up again after a license ends.
    const { cleanRoles } = await import("./access");
    const roles = data.roles === undefined ? cleanRoles(before?.roles) : cleanRoles(data.roles);
    if (roles.length) {
      const { loadRoles } = await import("../users/roles.server");
      const known = new Set(["admin", "viewer", ...(await loadRoles()).map((role) => role.id)]);
      if (roles.some((id) => !known.has(id)))
        throw new Error(
          "A role picked for this button was deleted. Reload the page and pick again.",
        );
    }
    const old = cleanRoles(before?.roles);
    if (roles.some((id) => !old.includes(id))) {
      const { requireFeature } = await import("../license/store.server");
      const { FEATURES } = await import("../edition");
      await requireFeature(FEATURES.roles, "Choosing who can run a button");
    }
    const { button, added } = await save({ ...data, roles }, await currentLimits(), me);
    const logins = await import("./my-logins.server");
    if (data.login.mode === "ask") {
      const mine = data.login.mine;
      if (mine?.username.trim() && (mine.password || (await logins.myLogin(me, button.id)))) {
        // The maker's own login, for them only.
        await logins.rememberMyLogin(me, button.id, mine);
      } else if (
        before?.login.mode === "saved" &&
        (before.createdBy ?? me) === me &&
        !(await logins.myLogin(me, button.id))
      ) {
        // Switched from one shared login to one each: the maker keeps the login they had saved.
        await logins.adoptLogin(me, button.id, {
          username: before.login.username,
          password: before.login.password,
        });
      }
    }
    const { audit } = await import("../audit/log.server");
    await audit(
      added ? "button.create" : "button.edit",
      `${button.name}: ${button.devices.map((d) => d.ip).join(", ")}; ${button.commands.length} commands${button.note ? "; with a note" : ""}; login ${button.login.mode === "saved" ? `everyone uses ${button.login.username}` : "each person's own"}; runs for ${await runnersAudit(me, button)}`,
    );
    return view(me);
  });

/** "Admin and NetOps", or "everyone with Use in Buttons", for the audit log. */
async function runnersAudit(me: string, button: StoredButton): Promise<string> {
  const { runnersText } = await import("./access");
  const names = (await accessOf(me)).runners(button);
  return names.length ? runnersText(names) : "everyone allowed in Settings → Roles";
}

/** Sets how buttons someone may not run show, for everyone (admins): greyed out or hidden. */
export const setButtonsNoAccess = createServerFn({ method: "POST" })
  .validator(z.object({ mode: z.enum(["grey", "hide"]) }))
  .handler(async ({ data }): Promise<ButtonsView> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "manage");
    const { saveNoAccess } = await import("./store.server");
    await saveNoAccess(data.mode);
    const { audit } = await import("../audit/log.server");
    await audit(
      "button.visibility",
      data.mode === "hide"
        ? "Buttons without permission: hidden"
        : "Buttons without permission: shown greyed out",
    );
    return view(me);
  });

/** Copies a button (admins): same devices, commands and login, named "<name> (copy)". Returns the copy's id with the list. */
export const duplicateButton = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<ButtonsView & { copyId: string }> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "manage");
    const { duplicateButton: duplicate, loadButtons } = await import("./store.server");
    const { currentLimits } = await import("../license/store.server");
    const original = (await loadButtons()).find((item) => item.id === data.id);
    const copy = await duplicate(data.id, await currentLimits(), me);
    const { audit } = await import("../audit/log.server");
    await audit("button.create", `${copy.name}: a copy of "${original?.name ?? ""}"`);
    // Logins of one's own are not copied: each person's stays on the button they saved it on,
    // except the copier's own, so the copy runs for them straight away.
    if (copy.login.mode === "ask") {
      const logins = await import("./my-logins.server");
      const mine = await logins.myLogin(me, data.id);
      if (mine) await logins.rememberMyLogin(me, copy.id, mine);
    }
    return { ...(await view(me)), copyId: copy.id };
  });

/** Saves the order of the buttons (admins), as arranged by dragging. */
export const reorderButtons = createServerFn({ method: "POST" })
  .validator(z.object({ ids: z.array(z.string().uuid()).max(10_000) }))
  .handler(async ({ data }): Promise<ButtonsView> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "manage");
    const { reorderButtons: reorder } = await import("./store.server");
    const ordered = await reorder(data.ids);
    const { audit } = await import("../audit/log.server");
    await audit(
      "button.order",
      ordered
        .map((item) => item.name)
        .join(", ")
        .slice(0, 1500),
    );
    return view(me);
  });

export const deleteButton = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<ButtonsView> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "manage");
    const { runningFor } = await import("./runs.server");
    if (runningFor(data.id))
      throw new Error("This button is running. Cancel it or wait, then delete it.");
    const { deleteButton: remove } = await import("./store.server");
    const gone = await remove(data.id);
    if (gone) {
      const { forgetButton } = await import("./my-logins.server");
      await forgetButton(gone.id);
      const { audit } = await import("../audit/log.server");
      await audit("button.delete", gone.name);
    }
    return view(me);
  });

/**
 * Runs a button. With one login each: the login typed now (saved for the clicker when `remember`
 * is on), or else the one the clicker saved on this button before.
 */
export const runButton = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().uuid(),
      username: z.string().max(80).optional(),
      password: z.string().max(200).optional(),
      remember: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }): Promise<ButtonRun> => {
    const { requireArea, clientAddress } = await import("../gate/session.server");
    const me = await requireArea("buttons", "use");
    const { loadButtons, lockReason, savedLogin } = await import("./store.server");
    const { currentLimits } = await import("../license/store.server");
    const buttons = await loadButtons();
    const button = buttons.find((item) => item.id === data.id);
    if (!button) throw new Error("That button was deleted. Reload the page.");
    if (button.backupJobId) throw new Error("This button runs a backup job. Reload the page.");
    // Settings → Roles let `me` press buttons (above); the button's own list must agree.
    const access = await accessOf(me);
    if (!access.canRun(button)) {
      const { audit } = await import("../audit/log.server");
      await audit("access.denied", `Buttons: "${button.name}" is limited to other roles`);
      throw new Error(access.refusal(button));
    }
    const locked = lockReason(buttons, button.id, await currentLimits());
    if (locked) throw new Error(locked);
    // The button's own saved login; or one typed now; or each device's login for the clicker (their
    // own first, then the shared ones). "Remember" keeps a typed login as their own device login.
    const typed =
      data.username?.trim() && data.password
        ? { username: data.username.trim(), password: data.password }
        : null;
    const fixed = savedLogin(button) ?? typed;
    const { loginResolver, rememberPersonal } = await import("../devices/logins.server");
    const login = fixed ?? (await loginResolver(me));
    if (typed && button.login.mode === "ask" && data.remember)
      await rememberPersonal(
        me,
        typed,
        button.devices.map((device) => device.ip),
      );
    const loginText = fixed ? `as ${fixed.username}` : "with device logins";
    // The run outlives this request, so the audit entry is told who started it.
    const who = { user: me, address: await clientAddress() };
    const { startRun } = await import("./runs.server");
    const { run } = startRun(button, login, me, async (result) => {
      const { audit } = await import("../audit/log.server");
      const failed = result.results.filter((item) => !item.ok);
      await audit(
        "button.run",
        `${button.name} (${loginText}): ${result.state}, ${result.ok} done, ${failed.length} failed${failed.length ? ` (${failed.map((item) => `${item.name || item.ip}: ${item.error}`).join("; ")})` : ""}`,
        who,
      );
    });
    return run;
  });

/** A run's progress and its log lines from index `from` on; a finished one from the history. */
export const getButtonRun = createServerFn({ method: "POST" })
  .validator(
    z.object({
      buttonId: z.string().uuid(),
      runId: z.string().uuid(),
      from: z.number().int().min(0).default(0),
    }),
  )
  .handler(async ({ data }): Promise<ButtonRun | null> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "view");
    const { liveRun } = await import("./runs.server");
    const current = liveRun(data.runId, data.from);
    await requireFullView(me, current?.buttonId ?? data.buttonId);
    if (current) return current;
    const { loadRuns } = await import("./store.server");
    const saved = (await loadRuns(data.buttonId)).find((run) => run.id === data.runId);
    return saved ? { ...saved, log: saved.log.slice(data.from), next: saved.log.length } : null;
  });

/** A button's kept runs, newest first. */
export const getButtonHistory = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<ButtonRun[]> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "view");
    await requireFullView(me, data.id);
    const { loadRuns } = await import("./store.server");
    return (await loadRuns(data.id)).reverse();
  });

export const cancelButtonRun = createServerFn({ method: "POST" })
  .validator(z.object({ runId: z.string().uuid() }))
  .handler(async ({ data }): Promise<boolean> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "use");
    const { cancelRun, liveRun } = await import("./runs.server");
    // Only someone who may run the button can stop it.
    const current = liveRun(data.runId);
    if (current) {
      const { loadButtons } = await import("./store.server");
      const button = (await loadButtons()).find((item) => item.id === current.buttonId);
      const access = await accessOf(me);
      if (button && !access.canRun(button)) throw new Error(access.refusal(button));
    }
    const cancelled = cancelRun(data.runId);
    if (cancelled) {
      const { audit } = await import("../audit/log.server");
      await audit("button.cancel");
    }
    return cancelled;
  });

/** Adds a button for a Config Backups job (admins). Clicking it runs the job. */
export const makeButtonForJob = createServerFn({ method: "POST" })
  .validator(z.object({ jobId: z.string().uuid(), name: z.string().max(80) }))
  .handler(async ({ data }): Promise<ButtonsView> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("buttons", "manage");
    const { loadJobs } = await import("../backups/saved-jobs.server");
    const job = (await loadJobs()).find((item) => item.id === data.jobId);
    if (!job) throw new Error("That backup job was deleted. Reload the page.");
    const { saveJobButton } = await import("./store.server");
    const { currentLimits } = await import("../license/store.server");
    const button = await saveJobButton(job.id, data.name, await currentLimits(), me);
    const { audit } = await import("../audit/log.server");
    await audit("button.create", `${button.name}: runs the backup job "${job.name}"`);
    return view(me);
  });
