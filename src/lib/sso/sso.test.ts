import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const { startFakeIdp } = (await import("../../../scripts/fake-idp.mjs")) as unknown as {
  startFakeIdp: (options: {
    port: number;
  }) => Promise<{ close: () => void; issuer: string; setNextUser: (name: string) => void }>;
};

process.env.PORTBEE_SSO_ALLOW_HTTP = "1";
const dir = await mkdtemp(path.join(tmpdir(), "sso-"));
process.chdir(dir);
const idp = await startFakeIdp({ port: 44440 });

const { beginSignIn, checkProvider, finishSignIn } = await import("./oidc.server.ts");
const { saveSso } = await import("./settings.server.ts");
const { DEFAULT_SSO } = await import("./types.ts");
const { saveGroupRoles } = await import("../users/group-roles.server.ts");
type Row = import("../users/group-roles.ts").GroupRole;
const setRows = (rows: Row[]) => saveGroupRoles(rows, () => true);
const ADMINS: Row = { group: "g-admins", label: "PortBee admins", role: "admin", source: "sso" };
const HELPDESK: Row = { group: "G-HELPDESK", label: "", role: "viewer", source: "sso" };
await setRows([ADMINS, HELPDESK]);

const settings = {
  ...DEFAULT_SSO,
  enabled: true,
  issuer: idp.issuer,
  clientId: "portbee",
  baseUrl: "http://portbee.test",
};

/** Plays the browser: follow the provider's redirect back to PortBee and return that address. */
async function goThroughProvider(user: string, secret = "idp-secret") {
  idp.setNextUser(user);
  const { url, pending } = await beginSignIn(settings, secret);
  const reply = await fetch(url, { redirect: "manual" });
  return { callback: reply.headers.get("location") ?? "", pending };
}

test("a full sign-in: admin, read-only, and refused", async () => {
  const sara = await goThroughProvider("sara");
  assert.match(sara.callback, /^http:\/\/portbee\.test\/sso\/callback\?code=/);
  const result = await finishSignIn(settings, "idp-secret", sara.callback, sara.pending);
  assert.deepEqual(result.ok && [result.username, result.role], ["sara", "admin"]);

  const omar = await goThroughProvider("omar");
  const omarResult = await finishSignIn(settings, "idp-secret", omar.callback, omar.pending);
  assert.equal(omarResult.ok && omarResult.role, "viewer", "group names match without case");

  const zaid = await goThroughProvider("zaid");
  const zaidResult = await finishSignIn(settings, "idp-secret", zaid.callback, zaid.pending);
  assert.match(!zaidResult.ok ? zaidResult.message : "", /not allowed/);
});

test("a custom role's group gets that role; an admin group still comes first", async () => {
  const { addRole } = await import("../users/roles.server.ts");
  const netops = await addRole({
    name: "Network ops",
    description: "Switch tools only",
    permissions: { find: "use", portsec: "use" },
  });
  await setRows([
    ADMINS,
    { group: "G-NETOPS", label: "", role: netops.id, source: "both" },
    HELPDESK,
  ]);

  const nadia = await goThroughProvider("nadia");
  const nadiaResult = await finishSignIn(settings, "idp-secret", nadia.callback, nadia.pending);
  assert.deepEqual(nadiaResult.ok && [nadiaResult.username, nadiaResult.role], [
    "nadia",
    netops.id,
  ]);

  // In both an admin group and the custom role's group: admin.
  const kim = await goThroughProvider("kim");
  const kimResult = await finishSignIn(settings, "idp-secret", kim.callback, kim.pending);
  assert.equal(kimResult.ok && kimResult.role, "admin");

  // The read-only group and nobody's group still behave as before.
  const omar = await goThroughProvider("omar");
  assert.equal((await finishSignIn(settings, "idp-secret", omar.callback, omar.pending)).ok, true);
  const zaid = await goThroughProvider("zaid");
  assert.equal((await finishSignIn(settings, "idp-secret", zaid.callback, zaid.pending)).ok, false);
});

test("everyone from the provider may sign in: with the chosen role; a listed group still wins", async () => {
  const everyone = { ...settings, allowEveryone: true, everyoneRole: "viewer" };
  // zaid is in no group: refused before, read-only now.
  const zaid = await goThroughProvider("zaid");
  const zaidResult = await finishSignIn(everyone, "idp-secret", zaid.callback, zaid.pending);
  assert.deepEqual(zaidResult.ok && [zaidResult.username, zaidResult.role], ["zaid", "viewer"]);
  // sara is in the admin group: still admin.
  const sara = await goThroughProvider("sara");
  const saraResult = await finishSignIn(everyone, "idp-secret", sara.callback, sara.pending);
  assert.equal(saraResult.ok && saraResult.role, "admin");
  // Everyone as admin.
  const zaid2 = await goThroughProvider("zaid");
  const asAdmin = await finishSignIn(
    { ...everyone, everyoneRole: "admin" },
    "idp-secret",
    zaid2.callback,
    zaid2.pending,
  );
  assert.equal(asAdmin.ok && asAdmin.role, "admin");
  // No groups needed to save it; but never with Entra's multi-tenant issuer (every Microsoft account).
  const { hasClientSecret: _ignored, ...plain } = everyone;
  const { loadGroupRoles } = await import("../users/group-roles.server.ts");
  const before = await loadGroupRoles();
  await setRows([]);
  await saveSso(plain, "idp-secret");
  await assert.rejects(saveSso({ ...plain, everyoneRole: "owner" }, ""), /Choose the role/);
  process.env.PORTBEE_SSO_ALLOW_HTTP = "1";
  await assert.rejects(
    saveSso(
      {
        ...plain,
        issuer: "https://login.microsoftonline.com/common/v2.0",
      },
      "",
    ),
    /must name your own tenant/,
  );
  await setRows(before);
});

test("forged or replayed answers are refused", async () => {
  const run = await goThroughProvider("sara");
  // Someone else's state (a link planted by an attacker) does not match this browser's.
  await assert.rejects(
    finishSignIn(settings, "idp-secret", run.callback, { ...run.pending, state: "attacker" }),
  );
  // A different PKCE verifier is refused by the provider.
  const run2 = await goThroughProvider("sara");
  await assert.rejects(
    finishSignIn(settings, "idp-secret", run2.callback, {
      ...run2.pending,
      verifier: "x".repeat(43),
    }),
  );
  // The same code cannot be used twice.
  const run3 = await goThroughProvider("sara");
  await finishSignIn(settings, "idp-secret", run3.callback, run3.pending);
  await assert.rejects(finishSignIn(settings, "idp-secret", run3.callback, run3.pending));
  // A wrong client secret is refused.
  const run4 = await goThroughProvider("sara");
  await assert.rejects(finishSignIn(settings, "wrong-secret", run4.callback, run4.pending));
  // An error from the provider is shown plainly.
  const denied = await finishSignIn(
    settings,
    "idp-secret",
    "http://portbee.test/sso/callback?error=access_denied&error_description=User+cancelled",
    run4.pending,
  );
  assert.match(!denied.ok ? denied.message : "", /User cancelled/);
});

test("provider check, and settings validation with an encrypted secret", async () => {
  const steps = await checkProvider(settings, "idp-secret");
  assert.ok(steps.every((step) => step.ok));
  assert.ok(steps.some((step) => step.text.includes("http://portbee.test/sso/callback")));
  const { hasClientSecret: _ignored, ...plain } = settings;
  const { loadGroupRoles } = await import("../users/group-roles.server.ts");
  const rows = await loadGroupRoles();
  await setRows([]);
  await assert.rejects(saveSso({ ...plain, allowEveryone: false }, "s"), /at least one SSO group/);
  await setRows(rows);
  await saveSso(plain, "idp-secret");
  assert.doesNotMatch(
    await readFile(path.join(dir, "data", "auth-settings.json"), "utf8"),
    /idp-secret/,
  );
  delete process.env.PORTBEE_SSO_ALLOW_HTTP;
  await assert.rejects(saveSso(plain, ""), /must be an https/);
  process.env.PORTBEE_SSO_ALLOW_HTTP = "1";
});

test.after(() => idp.close());

test("sign-in errors: the provider's own error is kept, with advice for known ones", async () => {
  const { explainSsoError } = await import("./oidc.server.ts");
  // openid-client's ResponseBodyError: a generic message, with Entra's error on the error itself.
  const fromEntra = Object.assign(
    new Error("server responded with an error in the response body"),
    {
      error: "invalid_client",
      error_description:
        "AADSTS7000215: Invalid client secret provided. Ensure the secret being sent in the request is the client secret value, not the client secret ID.",
    },
  );
  const secret = explainSsoError(fromEntra);
  assert.match(secret.detail, /AADSTS7000215: Invalid client secret/);
  assert.match(secret.hint ?? "", /Value \(not its Secret ID\)/);
  // An error wrapped in a cause: the cause's message is kept.
  const wrapped = new Error("invalid response encountered", {
    cause: new Error('unexpected JWT "iss" (issuer) claim value'),
  });
  const issuer = explainSsoError(wrapped);
  assert.match(issuer.detail, /invalid response encountered · unexpected JWT "iss"/);
  assert.match(issuer.hint ?? "", /issuer doesn't match/);
  assert.equal(explainSsoError(new Error("something new")).hint, null);
});

test("Test SSO sign-in: what the provider sent comes back with the result, and the account can be chosen", async () => {
  process.env.PORTBEE_SSO_ALLOW_HTTP = "1";
  const { url } = await beginSignIn(settings, "idp-secret", true);
  assert.equal(new URL(url).searchParams.get("prompt"), "select_account");
  const { url: plain } = await beginSignIn(settings, "idp-secret");
  assert.equal(new URL(plain).searchParams.get("prompt"), null, "a real sign-in doesn't ask");

  const sara = await goThroughProvider("sara");
  const ok = await finishSignIn(settings, "idp-secret", sara.callback, sara.pending);
  assert.ok(ok.ok);
  assert.equal(ok.seen.username, "sara");
  assert.deepEqual(ok.seen.groups, ["g-admins"]);
  assert.equal(ok.seen.tooManyGroups, false);
  assert.ok(ok.seen.claimNames.includes("groups"));

  // Refused: what was sent is still there, to show why.
  const zaid = await goThroughProvider("zaid");
  const refused = await finishSignIn(settings, "idp-secret", zaid.callback, zaid.pending);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.seen?.groups, []);
  assert.equal(refused.seen?.username, "zaid");
  assert.equal(JSON.stringify(refused.seen).includes("eyJ"), false, "never a token");
  delete process.env.PORTBEE_SSO_ALLOW_HTTP;
});
