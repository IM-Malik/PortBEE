import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { InventoryView } from "./types";
import type { LoginCoverage, LoginView } from "./logins";

export type DeviceLoginsView = { logins: LoginView[]; coverage: LoginCoverage };
import { isDeviceAddress } from "./tree.ts";

async function view(): Promise<InventoryView> {
  const { loadInventory } = await import("./store.server");
  const { currentLimits } = await import("../license/store.server");
  const limits = await currentLimits();
  return { ...(await loadInventory()), limit: limits.switches, limitName: limits.name };
}

export const getInventory = createServerFn({ method: "GET" }).handler(
  async (): Promise<InventoryView> => {
    const { requireUser } = await import("../gate/session.server");
    await requireUser();
    return view();
  },
);

/** A type's id (required), and the vendor choice: a vendor's id, or "" for none. See kinds.ts. */
const type = z.string().trim().min(1, "Choose the device's type.").max(40);
const vendor = z.string().trim().max(40);
const kind = z.enum(["type", "vendor"]);
const kindName = z.string().trim().min(1, "Give it a name.").max(40);
/** An address already in the list (older lists may hold looser ones, which can still be edited or deleted). */
const ip = z
  .string()
  .trim()
  .regex(/^[\w.:-]{1,64}$/, "Enter the device's IP address or hostname.");
/** A new address: a real IPv4, IPv6 or hostname. */
const newAddress = z
  .string()
  .trim()
  .refine(isDeviceAddress, "Enter a real IP address (like 10.0.0.1) or hostname.");
const name = z.string().trim().max(80);
const groupName = z.string().trim().min(1, "Give the group a name.").max(60);
const groupId = z.string().max(80).nullable();

const changeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add-device"), name, ip: newAddress, type, vendor, groupId }),
  z.object({ action: z.literal("edit-device"), ip, name, newIp: ip, type, vendor, groupId }),
  z.object({ action: z.literal("delete-devices"), ips: z.array(ip).min(1).max(5000) }),
  z.object({ action: z.literal("move-devices"), ips: z.array(ip).min(1).max(5000), groupId }),
  z.object({ action: z.literal("add-group"), name: groupName, parentId: groupId }),
  z.object({ action: z.literal("rename-group"), id: z.string().max(80), name: groupName }),
  z.object({ action: z.literal("move-group"), id: z.string().max(80), parentId: groupId }),
  z.object({ action: z.literal("delete-group"), id: z.string().max(80) }),
  z.object({ action: z.literal("save-text"), text: z.string().max(500_000) }),
  z.object({ action: z.literal("add-kind"), kind, name: kindName }),
  z.object({ action: z.literal("rename-kind"), kind, id: z.string().max(40), name: kindName }),
  z.object({ action: z.literal("delete-kind"), kind, id: z.string().max(40) }),
]);
export type InventoryChange = z.infer<typeof changeSchema>;

/** Every change to the inventory goes through here (admins only), and is written to the audit log. */
export const changeInventory = createServerFn({ method: "POST" })
  .validator(changeSchema)
  .handler(async ({ data }): Promise<InventoryView & { problems: string[] }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("devices", "manage");
    const { applyChange } = await import("./change.server");
    const { problems, summary } = await applyChange(data);
    // A device taken off the list (or given another address) loses its remembered SSH key, so an
    // address used again later starts fresh.
    const { loadInventory } = await import("./store.server");
    const { forgetHostKeys, loadHostKeys } = await import("../ssh/host-keys.server");
    const listed = new Set((await loadInventory()).devices.map((device) => device.ip));
    await forgetHostKeys(Object.keys(await loadHostKeys()).filter((host) => !listed.has(host)));
    const { audit } = await import("../audit/log.server");
    await audit("devices.change", summary);
    return { ...(await view()), problems };
  });

// ---- SSH host keys (S-2) ------------------------------------------------------------------------

export type DeviceHostKey = {
  fingerprint: string;
  firstSeen: string;
  changed: { fingerprint: string; seenAt: string } | null;
};

async function hostKeysView(): Promise<Record<string, DeviceHostKey>> {
  const { loadInventory } = await import("./store.server");
  const { loadHostKeys } = await import("../ssh/host-keys.server");
  const listed = new Set((await loadInventory()).devices.map((device) => device.ip));
  const out: Record<string, DeviceHostKey> = {};
  for (const [host, key] of Object.entries(await loadHostKeys())) {
    if (listed.has(host))
      out[host] = {
        fingerprint: key.fingerprint,
        firstSeen: key.firstSeen,
        changed: key.changed ?? null,
      };
  }
  return out;
}

/** Each listed device's remembered SSH key, and a different key it showed since, if any. */
export const getHostKeys = createServerFn({ method: "GET" }).handler(
  async (): Promise<Record<string, DeviceHostKey>> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("devices", "view");
    return hostKeysView();
  },
);

/** "Trust the new key": after a replacement, a reset or a firmware reinstall. */
export const trustDeviceKey = createServerFn({ method: "POST" })
  .validator(z.object({ ip: z.string().max(80) }))
  .handler(async ({ data }): Promise<Record<string, DeviceHostKey>> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("devices", "manage");
    const { loadInventory } = await import("./store.server");
    const device = (await loadInventory()).devices.find((item) => item.ip === data.ip);
    if (!device) throw new Error("That device is not in the list any more.");
    const { trustNewKey } = await import("../ssh/host-keys.server");
    const { from, to } = await trustNewKey(device.ip);
    const { audit } = await import("../audit/log.server");
    await audit(
      "devices.hostkey",
      `${device.name ? `${device.name} (${device.ip})` : device.ip}: ${to ? `trusted the new key ${to} (was ${from})` : "forgot the key; the next connection remembers it"}`,
    );
    return hostKeysView();
  });

// ---- Device logins ------------------------------------------------------------------------------

const loginScope = z.enum(["shared", "personal"]);
const targetIps = z.array(z.string().max(80)).max(5000);
const loginInput = z.object({
  scope: loginScope,
  id: z.string().max(80).nullable(),
  name: z.string().trim().max(60),
  username: z.string().trim().min(1, "Type the username.").max(80),
  password: z.string().max(200),
  groups: z.array(z.string().max(80)).max(2000),
  devices: targetIps,
  excluded: targetIps,
});

/** The logins the signed-in person can see (no passwords), and which one each device uses for them. */
export const getDeviceLogins = createServerFn({ method: "GET" }).handler(
  async (): Promise<DeviceLoginsView> => {
    const { requireUser } = await import("../gate/session.server");
    const me = await requireUser();
    const { coverageFor, loginsFor } = await import("./logins.server");
    return { logins: await loginsFor(me), coverage: await coverageFor(me) };
  },
);

export const saveDeviceLogin = createServerFn({ method: "POST" })
  .validator(loginInput)
  .handler(async ({ data }): Promise<DeviceLoginsView> => {
    // Shared logins are changed by those who manage devices; personal ones by their owner.
    const { requireArea, requireUser } = await import("../gate/session.server");
    const me =
      data.scope === "shared" ? await requireArea("devices", "manage") : await requireUser();
    const { coverageFor, loginsFor, saveLogin } = await import("./logins.server");
    const saved = await saveLogin(data.scope, me, data);
    const { audit } = await import("../audit/log.server");
    await audit(
      "devices.login.save",
      `${data.scope === "shared" ? "shared" : "personal"} login ${saved.name} (${saved.username})${data.id ? "" : ", new"}${data.password && data.id ? ", password changed" : ""}`,
    );
    return { logins: await loginsFor(me), coverage: await coverageFor(me) };
  });

export const deleteDeviceLogin = createServerFn({ method: "POST" })
  .validator(z.object({ scope: loginScope, id: z.string().max(80) }))
  .handler(async ({ data }): Promise<DeviceLoginsView> => {
    // Shared logins are changed by those who manage devices; personal ones by their owner.
    const { requireArea, requireUser } = await import("../gate/session.server");
    const me =
      data.scope === "shared" ? await requireArea("devices", "manage") : await requireUser();
    const { coverageFor, deleteLogin, loginsFor } = await import("./logins.server");
    const name = await deleteLogin(data.scope, me, data.id);
    const { audit } = await import("../audit/log.server");
    await audit("devices.login.delete", `${data.scope} login ${name}`);
    return { logins: await loginsFor(me), coverage: await coverageFor(me) };
  });

/**
 * Signs in to one device with a login, and back out: does it work? Uses the saved password, or the
 * one being typed (before saving).
 */
export const testDeviceLogin = createServerFn({ method: "POST" })
  .validator(
    z.object({
      scope: loginScope,
      id: z.string().max(80).nullable(),
      username: z.string().trim().max(80),
      password: z.string().max(200),
      ip: z.string().max(80),
    }),
  )
  .handler(async ({ data }): Promise<{ ok: boolean; text: string }> => {
    // Shared logins are changed by those who manage devices; personal ones by their owner.
    const { requireArea, requireUser } = await import("../gate/session.server");
    const me =
      data.scope === "shared" ? await requireArea("devices", "manage") : await requireUser();
    const { loadInventory } = await import("./store.server");
    const inventory = await loadInventory();
    const device = inventory.devices.find((item) => item.ip === data.ip);
    if (!device) throw new Error("That device is not in the list any more.");
    const { passwordOf, readLogins } = await import("./logins.server");
    // A saved shared password is only sent to devices that login is set on (S-14). Otherwise a
    // devices admin could add a device at an address they control and capture the password with
    // Test. To test it anywhere else, the password has to be typed (and is then known anyway).
    if (data.scope === "shared" && data.id && !data.password) {
      const { devicesReached } = await import("./logins");
      const login = (await readLogins()).shared.find((item) => item.id === data.id);
      if (login && !devicesReached(inventory, login).includes(device.ip)) {
        return {
          ok: false,
          text: "This login isn't saved for that device, so its saved password isn't sent there. Save the login with the device ticked first, or type the password to test it.",
        };
      }
    }
    const saved = data.id ? await passwordOf(data.scope, me, data.id) : null;
    const username = data.username || saved?.username || "";
    const password = data.password || saved?.password || "";
    if (!username || !password) return { ok: false, text: "Type the username and password first." };
    const { connectSwitch } = await import("../ssh/options");
    const label = device.name ? `${device.name} (${device.ip})` : device.ip;
    let result: { ok: boolean; text: string };
    try {
      const conn = await connectSwitch(device.ip, username, password, 10000);
      conn.end();
      result = { ok: true, text: `Signed in to ${label} as ${username}.` };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result = {
        ok: false,
        text: /authentication|All configured authentication methods failed/i.test(message)
          ? `${label} refused the login for ${username}.`
          : /ECONNREFUSED/.test(message)
            ? `Nothing answered on SSH (port 22) at ${label}.`
            : /EHOSTUNREACH|ENETUNREACH|Timed out|ETIMEDOUT/i.test(message)
              ? `${label} did not answer in time.`
              : message,
      };
    }
    const { audit } = await import("../audit/log.server");
    await audit(
      "devices.login.test",
      `${username} on ${label}: ${result.ok ? "signed in" : "failed"}`,
    );
    return result;
  });
