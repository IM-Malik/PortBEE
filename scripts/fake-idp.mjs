#!/usr/bin/env node
/**
 * A pretend OpenID Connect provider (like Entra ID or Okta), for testing single sign-on.
 *
 *   node scripts/fake-idp.mjs [port]
 *
 * Client ID "portbee", secret "idp-secret". There is no password page: /authorize signs in the
 * "next user" at once (default sara). Set it with  POST /test/next-user?u=omar
 * Users and their groups: sara [g-admins], omar [g-helpdesk], zaid [], malik [g-admins],
 * nadia [g-netops] (for a custom role), kim [g-netops, g-admins] (admin wins).
 * ID tokens are really signed (RS256), and PKCE, state and nonce are really checked.
 */
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

/** @type {Record<string, string[]>} */
const USERS = {
  sara: ["g-admins"],
  omar: ["g-helpdesk"],
  zaid: [],
  malik: ["g-admins"],
  nadia: ["g-netops"],
  kim: ["g-netops", "g-admins"],
};

/**
 * @param {{ port?: number, clientId?: string, clientSecret?: string }} [options]
 * @returns {Promise<{ close: () => void, issuer: string, setNextUser: (name: string) => void }>}
 */
export async function startFakeIdp({
  port = 4444,
  clientId = "portbee",
  clientSecret = "idp-secret",
} = {}) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const issuer = `http://127.0.0.1:${port}`;
  /** @type {Map<string, { user: string, nonce: string, challenge: string, redirect: string }>} */
  const codes = new Map();
  let nextUser = "sara";

  /** @param {http.ServerResponse} res @param {number} status @param {unknown} body */
  const json = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    }
    if (url.pathname === "/jwks") return json(res, 200, { keys: [jwk] });
    if (url.pathname === "/test/next-user") {
      nextUser = url.searchParams.get("u") ?? "sara";
      return json(res, 200, { nextUser });
    }
    if (url.pathname === "/authorize") {
      const p = url.searchParams;
      if (p.get("client_id") !== clientId) return json(res, 400, { error: "invalid_client" });
      if (p.get("code_challenge_method") !== "S256" || !p.get("code_challenge"))
        return json(res, 400, { error: "pkce_required" });
      const code = randomBytes(16).toString("hex");
      const redirect = p.get("redirect_uri") ?? "";
      codes.set(code, {
        user: nextUser,
        nonce: p.get("nonce") ?? "",
        challenge: p.get("code_challenge") ?? "",
        redirect,
      });
      const back = new URL(redirect);
      back.searchParams.set("code", code);
      back.searchParams.set("state", p.get("state") ?? "");
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (url.pathname === "/token" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      const basic = (req.headers.authorization ?? "").replace(/^Basic /, "");
      const [id, secret] = basic
        ? Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent)
        : [form.get("client_id"), form.get("client_secret")];
      if (id !== clientId || secret !== clientSecret)
        return json(res, 401, { error: "invalid_client" });
      const grant = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (!grant) return json(res, 400, { error: "invalid_grant" });
      if (form.get("redirect_uri") !== grant.redirect)
        return json(res, 400, {
          error: "invalid_grant",
          error_description: "redirect_uri mismatch",
        });
      const verifier = form.get("code_verifier") ?? "";
      if (createHash("sha256").update(verifier).digest("base64url") !== grant.challenge)
        return json(res, 400, { error: "invalid_grant", error_description: "PKCE" });
      const idToken = await new SignJWT({
        nonce: grant.nonce,
        preferred_username: grant.user,
        groups: USERS[grant.user] ?? [],
      })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(issuer)
        .setAudience(clientId)
        .setSubject(`sub-${grant.user}`)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return json(res, 200, {
        access_token: randomBytes(12).toString("hex"),
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken,
      });
    }
    json(res, 404, { error: "not_found" });
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(undefined)));
  return { close: () => server.close(), issuer, setNextUser: (name) => (nextUser = name) };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "")) {
  const port = Number(process.argv[2] ?? 4444);
  const idp = await startFakeIdp({ port });
  console.log(`Fake identity provider at ${idp.issuer}`);
}
