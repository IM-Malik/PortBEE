import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SsoSettings } from "./types";

// SSO is an Enterprise feature. Only admins see or change its settings.

const ssoSchema = z.object({
  enabled: z.boolean(),
  label: z.string().trim().max(40),
  issuer: z.string().trim().max(500),
  clientId: z.string().trim().max(300),
  baseUrl: z.string().trim().max(300),
  scopes: z.string().trim().max(300),
  usernameClaim: z.string().trim().max(60),
  groupsClaim: z.string().trim().max(60),
  allowEveryone: z.boolean().default(false),
  everyoneRole: z.string().max(100).default("viewer"),
});

export const getSsoSettings = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ sso: SsoSettings; unlocked: boolean }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { loadSso } = await import("./settings.server");
    const { hasFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    return { sso: await loadSso(), unlocked: await hasFeature(FEATURES.sso) };
  },
);

export const saveSsoSettings = createServerFn({ method: "POST" })
  .validator(ssoSchema.extend({ clientSecret: z.string().max(1000).nullable() }))
  .handler(async ({ data }): Promise<SsoSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.sso, "Single sign-on");
    const { clientSecret, ...settings } = data;
    if (settings.allowEveryone) {
      const { requireRolesWithinMine } = await import("../users/group-roles.server");
      await requireRolesWithinMine([settings.everyoneRole]);
    }
    const { saveSso } = await import("./settings.server");
    const saved = await saveSso(settings, clientSecret);
    const { audit } = await import("../audit/log.server");
    const { roleName } = await import("../users/roles.server");
    await audit(
      "auth.settings",
      `SSO ${saved.enabled ? "on" : "off"}: ${saved.issuer}${saved.allowEveryone ? `, everyone else from the provider as ${await roleName(saved.everyoneRole)}` : ""}`,
    );
    return saved;
  });

export const testSsoSettings = createServerFn({ method: "POST" })
  .validator(ssoSchema.extend({ clientSecret: z.string().max(1000) }))
  .handler(async ({ data }): Promise<{ ok: boolean; text: string }[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.sso, "Single sign-on");
    const { clientSecret, ...settings } = data;
    const { ssoClientSecret } = await import("./settings.server");
    const { checkProvider } = await import("./oidc.server");
    return checkProvider(
      { ...settings, hasClientSecret: true },
      clientSecret || (await ssoClientSecret()),
    );
  });
