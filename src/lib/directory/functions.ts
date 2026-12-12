import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { LdapSettings, LdapTestStep } from "./types";

// Directory sign-in is an Enterprise feature. Only admins see or change it.

const ldapSchema = z.object({
  enabled: z.boolean(),
  url: z.string().trim().max(300),
  startTls: z.boolean(),
  verifyCert: z.boolean(),
  caCert: z.string().max(20000),
  bindDn: z.string().trim().max(500),
  baseDn: z.string().trim().max(500),
  userFilter: z.string().trim().max(500),
  usernameAttribute: z.string().trim().max(60),
  nested: z.boolean(),
});

export const getSignInSettings = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ ldap: LdapSettings; unlocked: boolean }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { loadLdap } = await import("./settings.server");
    const { hasFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    return { ldap: await loadLdap(), unlocked: await hasFeature(FEATURES.ldap) };
  },
);

export const saveLdapSettings = createServerFn({ method: "POST" })
  .validator(ldapSchema.extend({ bindPassword: z.string().max(500).nullable() }))
  .handler(async ({ data }): Promise<LdapSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.ldap, "Directory sign-in");
    const { bindPassword, ...settings } = data;
    const { saveLdap } = await import("./settings.server");
    const saved = await saveLdap(settings, bindPassword);
    const { audit } = await import("../audit/log.server");
    await audit("auth.settings", `directory sign-in ${saved.enabled ? "on" : "off"}: ${saved.url}`);
    return saved;
  });

/** Tries the settings as typed (not yet saved). With a username and password, also walks through a full sign-in. */
export const testLdapSettings = createServerFn({ method: "POST" })
  .validator(
    ldapSchema.extend({
      bindPassword: z.string().max(500),
      testUser: z.string().max(128),
      testPassword: z.string().max(500),
    }),
  )
  .handler(async ({ data }): Promise<LdapTestStep[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.ldap, "Directory sign-in");
    const { bindPassword, testUser, testPassword, ...settings } = data;
    const { ldapBindPassword } = await import("./settings.server");
    const password = bindPassword || (await ldapBindPassword());
    const full = { ...settings, hasBindPassword: Boolean(password) };
    const { ldapAuthenticate, ldapCheckConnection } = await import("./ldap.server");
    if (!testUser.trim()) return ldapCheckConnection(full, password);
    const steps: LdapTestStep[] = [];
    await ldapAuthenticate(full, password, testUser, testPassword, (step) => steps.push(step));
    return steps;
  });
