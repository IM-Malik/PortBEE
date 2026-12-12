import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { ThemeId } from "../appearance/types";
import type { Permissions } from "../users/permissions";
import type { Role } from "../users/types";

/** Who is signed in, and their role right now (roles stay in force after the license ends). */
export const gateMe = createServerFn({ method: "GET" }).handler(
  async (): Promise<{
    username: string | null;
    role: Role | null;
    roleName: string | null;
    permissions: Permissions | null;
    theme: ThemeId | null;
    /** local: a PortBee password. directory / sso: signs in elsewhere, so no password to change here. */
    source: "local" | "directory" | "sso" | null;
  }> => {
    const { currentAccount } = await import("./session.server");
    const account = await currentAccount();
    if (!account)
      return {
        username: null,
        role: null,
        roleName: null,
        permissions: null,
        theme: null,
        source: null,
      };
    const { appearanceFor } = await import("../appearance/store.server");
    const { roleName } = await import("../users/roles.server");
    // The account already says everything; no need to list every user to find this one (E-1).
    return {
      username: account.username,
      role: account.role,
      roleName: await roleName(account.role),
      permissions: account.permissions,
      theme: (await appearanceFor(account.username)).theme,
      source: account.source,
    };
  },
);

const loginSchema = z.object({
  username: z.string().trim().min(1).max(80),
  password: z.string().min(1).max(200),
});

export const gateLogin = createServerFn({ method: "POST" })
  .validator(loginSchema)
  .handler(async ({ data }): Promise<{ username: string }> => {
    const { clientAddress, setSession, verifyAccount } = await import("./session.server");
    const { audit } = await import("../audit/log.server");
    const address = await clientAddress();
    let result: Awaited<ReturnType<typeof verifyAccount>>;
    try {
      result = await verifyAccount(data.username, data.password, address);
    } catch (err) {
      await audit("signin.fail", `${data.username} (blocked: too many tries)`, {
        user: null,
        address,
      });
      throw err;
    }
    if ("error" in result) {
      await audit("signin.fail", `${data.username}: ${result.error}`, { user: null, address });
      throw new Error(result.error);
    }
    await setSession(result.username);
    await audit("signin.ok", result.via === "directory" ? "via directory (LDAP)" : "", {
      user: result.username,
      address,
    });
    return { username: result.username };
  });

/**
 * Open to everyone, for the sign-in page: whether this is a fresh install (setup page), and
 * whether to show a "Sign in with …" button.
 */
export const gateSetupState = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ needed: boolean; sso: { label: string } | null; directory: boolean }> => {
    const { directoryActive, setupNeeded, ssoActive } = await import("./session.server");
    const needed = await setupNeeded();
    if (needed) return { needed, sso: null, directory: false };
    // Directory users sign in with the same form, so the page says the form is theirs too.
    const directory = Boolean(await directoryActive());
    if (!(await ssoActive())) return { needed, sso: null, directory };
    const { loadSso } = await import("../sso/settings.server");
    return { needed, sso: { label: (await loadSso()).label }, directory };
  },
);

/** Step 1 of SSO: where to send the browser. Open to everyone (it is how people sign in). */
export const ssoStart = createServerFn({ method: "POST" }).handler(
  async (): Promise<{ url: string }> => {
    const { setSsoPending, ssoActive } = await import("./session.server");
    if (!(await ssoActive())) throw new Error("Single sign-on is not turned on.");
    const { loadSso, ssoClientSecret } = await import("../sso/settings.server");
    const { beginSignIn } = await import("../sso/oidc.server");
    const { url, pending } = await beginSignIn(await loadSso(), await ssoClientSecret());
    await setSsoPending(pending);
    return { url };
  },
);

/**
 * Test SSO sign-in (Settings → Sign-in → Groups and roles): goes through the provider like a real
 * sign-in, with the saved settings (SSO may still be off), and shows what the provider sent and the
 * role it would give. Nobody is signed in and no account is made.
 */
export const ssoTestStart = createServerFn({ method: "POST" }).handler(
  async (): Promise<{ url: string }> => {
    const { requireArea, setSsoPending } = await import("./session.server");
    const me = await requireArea("signin", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.sso, "Single sign-on");
    const { loadSso, ssoClientSecret } = await import("../sso/settings.server");
    const settings = await loadSso();
    if (!settings.issuer || !settings.clientId || !settings.baseUrl)
      throw new Error("Fill in and save the single sign-on settings above first.");
    const { beginSignIn } = await import("../sso/oidc.server");
    const { url, pending } = await beginSignIn(settings, await ssoClientSecret(), true);
    await setSsoPending({ ...pending, test: me });
    return { url };
  },
);

async function testReport(
  result: import("../sso/oidc.server").SsoResult,
): Promise<import("../sso/types").SsoTestReport> {
  const { loadSso } = await import("../sso/settings.server");
  const { loadGroupRoles } = await import("../users/group-roles.server");
  const { matchGroups } = await import("../users/group-roles");
  const { roleExists, roleName } = await import("../users/roles.server");
  const settings = await loadSso();
  const seen = result.seen;
  const groups = seen?.groups ?? [];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const rows: Awaited<ReturnType<typeof loadGroupRoles>> = [];
  for (const row of await loadGroupRoles()) if (await roleExists(row.role)) rows.push(row);
  const ssoRows = rows.filter((row) => row.source !== "directory");
  const found = matchGroups(rows, "sso", groups, same);
  const hints: string[] = [];
  if (seen && !groups.length) {
    if (seen.tooManyGroups)
      hints.push(
        'The account is in more groups than the provider puts in a token (Entra: over 200). In Entra, Token configuration → groups claim: choose "Groups assigned to the application" and assign the PortBee groups to the app (Enterprise applications → PortBee → Users and groups).',
      );
    else if (seen.claimNames.includes(seen.groupsClaim))
      hints.push(
        `The "${seen.groupsClaim}" claim was sent, but empty: the provider doesn't count this account as a member of any group it sends. With Entra's "Groups assigned to the application", only groups assigned to the app are sent: assign the group itself (not only the person) in Enterprise applications → PortBee → Users and groups. Otherwise, add the account to the group in Entra.`,
      );
    else if (seen.roles.length)
      hints.push(
        `No "${seen.groupsClaim}" claim was sent, but "roles" was. Either Entra's "Emit groups as role claims" is on (turn it off), or you use app roles: then set Groups claim to roles in the settings above and add the role values in Groups and roles.`,
      );
    else
      hints.push(
        `No "${seen.groupsClaim}" claim was sent. In Entra: App registrations → PortBee → Token configuration → Add groups claim, tick Security groups (or Groups assigned to the application), and make sure it's ticked for the ID token. With "Groups assigned to the application", assign the groups themselves to the app (not only the people), in Enterprise applications → PortBee → Users and groups.`,
      );
  }
  if (groups.length && !found && ssoRows.length)
    hints.push(
      "None of the groups sent is in Groups and roles. Entra sends each group's Object ID (a long ID like 4f1c2a9e-…), not its name: copy the Object ID from Entra → Groups → the group → Overview, and add it with For set to SSO or Directory and SSO.",
    );
  if (groups.length && !ssoRows.length)
    hints.push("Groups and roles has no row for SSO yet: add the groups you want to let in.");
  let decided: string | null = null;
  let name: string | null = null;
  if (found) {
    name = await roleName(found.row.role);
    decided = `Row ${found.index + 1} (${found.row.label || found.row.group}) is the first row with one of these groups.`;
  } else if (result.ok) {
    name = await roleName(result.role);
    decided = "No row matches; everyone else from the provider is let in with this role.";
  }
  const labelOf = (id: string) => ssoRows.find((row) => same(row.group, id));
  return {
    ok: result.ok,
    message: result.ok ? null : result.message,
    username: seen?.username ?? null,
    roleName: result.ok ? (name ?? (await roleName(result.role))) : null,
    decided: result.ok ? decided : null,
    groupsClaim: seen?.groupsClaim ?? settings.groupsClaim,
    groups: groups.map((id) => ({
      id,
      label: labelOf(id)?.label || null,
      listed: Boolean(labelOf(id)),
    })),
    roles: seen?.roles ?? [],
    tooManyGroups: seen?.tooManyGroups ?? false,
    tenant: seen?.tenant ?? null,
    claimNames: seen?.claimNames ?? [],
    hints,
  };
}

/** Step 2 of SSO: the provider sent the browser back. Checks everything and signs the person in. */
export const ssoFinish = createServerFn({ method: "POST" })
  .validator(z.object({ url: z.string().url().max(4000) }))
  .handler(
    async ({
      data,
    }): Promise<{ username: string } | { test: import("../sso/types").SsoTestReport }> => {
      const { clientAddress, rememberExternal, setSession, ssoActive, takeSsoPending } =
        await import("./session.server");
      const { audit } = await import("../audit/log.server");
      const address = await clientAddress();
      const pending = await takeSsoPending();
      if (!pending)
        throw new Error(
          "This sign-in link expired or was already used. Start again from the sign-in page.",
        );
      if (pending.test) {
        // A test: only for the admin who started it, in this browser. Nobody is signed in.
        const { currentUser, requireArea } = await import("./session.server");
        if ((await currentUser()) !== pending.test)
          throw new Error("This test was started by another account. Start it again in Settings.");
        await requireArea("signin", "manage");
        const { loadSso, ssoClientSecret } = await import("../sso/settings.server");
        const { explainSsoError, finishSignIn } = await import("../sso/oidc.server");
        let tested: Awaited<ReturnType<typeof finishSignIn>>;
        try {
          tested = await finishSignIn(await loadSso(), await ssoClientSecret(), data.url, pending);
        } catch (err) {
          const { detail, hint } = explainSsoError(err);
          await audit("signin.test", `failed: ${detail}`);
          throw new Error(hint ? `${detail} ${hint}` : detail, { cause: err });
        }
        const report = await testReport(tested);
        await audit(
          "signin.test",
          `${report.username ?? "unknown account"}: ${report.ok ? `would sign in as ${report.roleName}` : "would be refused"}; ${report.groups.length} group${report.groups.length === 1 ? "" : "s"} sent`,
        );
        return { test: report };
      }
      if (!(await ssoActive())) throw new Error("Single sign-on is not turned on.");
      const { loadSso, ssoClientSecret } = await import("../sso/settings.server");
      const { explainSsoError, finishSignIn } = await import("../sso/oidc.server");
      let result: Awaited<ReturnType<typeof finishSignIn>>;
      try {
        result = await finishSignIn(await loadSso(), await ssoClientSecret(), data.url, pending);
      } catch (err) {
        // The provider's own error (Entra: "AADSTS…"), so the audit log says what really went wrong.
        const { detail, hint } = explainSsoError(err);
        await audit("signin.fail", `SSO: ${detail}`, { user: null, address });
        const code = detail.match(/AADSTS\d+/)?.[0];
        throw new Error(
          hint
            ? `The sign-in could not be completed${code ? ` (${code})` : ""}. ${hint}`
            : "The sign-in could not be checked. Start again from the sign-in page; if it keeps failing, an admin can see the reason in Settings → Audit log.",
          { cause: err },
        );
      }
      if (!result.ok) {
        // Who tried, when the provider said: a failed sign-in with no name can't be followed up.
        await audit(
          "signin.fail",
          `SSO${result.username ? ` ${result.username}` : ""}: ${result.logged ?? result.message}`,
          { user: null, address },
        );
        throw new Error(result.message);
      }
      const saved = await rememberExternal(result.username, result.role, "sso");
      if ("error" in saved) {
        await audit("signin.fail", `SSO ${result.username}: ${saved.error}`, {
          user: null,
          address,
        });
        throw new Error(saved.error);
      }
      await setSession(saved.username);
      await audit(
        "signin.ok",
        `via SSO (${await (await import("../users/roles.server")).roleName(result.role)})`,
        {
          user: saved.username,
          address,
        },
      );
      return { username: saved.username };
    },
  );

const setupSchema = z.object({
  code: z.string().trim().min(1).max(40),
  username: z.string().trim().min(1).max(40),
  password: z.string().min(1).max(200),
});

/** Creates the owner account. Needs the one-time code from the server console, and works only once. */
export const gateSetup = createServerFn({ method: "POST" })
  .validator(setupSchema)
  .handler(async ({ data }): Promise<{ username: string }> => {
    const { clientAddress, completeSetup, setSession } = await import("./session.server");
    const address = await clientAddress();
    const username = await completeSetup(data.code, data.username, data.password, address);
    await setSession(username);
    const { audit } = await import("../audit/log.server");
    await audit("setup", username, { user: username, address });
    return { username };
  });

export const gateLogout = createServerFn({ method: "POST" }).handler(
  async (): Promise<{ ok: true }> => {
    const { clearSession, currentUser, endSessions } = await import("./session.server");
    const { audit } = await import("../audit/log.server");
    const me = await currentUser();
    await audit("signin.out");
    // Signs this person out everywhere, not only in this browser (S-6): a copied cookie stops working too.
    if (me) await endSessions(me);
    await clearSession();
    return { ok: true };
  },
);
