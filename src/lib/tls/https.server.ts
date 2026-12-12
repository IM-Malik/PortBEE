import { execFile } from "node:child_process";
import { X509Certificate, createPrivateKey } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { certPath, inspect, keyPath, readKey, tlsDir } from "../../../scripts/tls/load.mjs";
import { cleanNames, selfSigned, signingRequest } from "../../../scripts/tls/x509.mjs";
import type { CertInfo, HttpsStatus } from "./types.ts";

/**
 * Settings → HTTPS: the certificate PortBee serves with, in data/tls/ (the same files
 * `npm run cert` writes). While PortBee already serves HTTPS, a new certificate is picked up
 * within seconds (scripts/start.mjs watches the files); switching from plain HTTP to HTTPS, or
 * back, needs a restart.
 */
const requestKey = () => path.join(tlsDir(), "request-key.pem");
const requestCsr = () => path.join(tlsDir(), "request.csr");

async function save(file: string, text: string, secret = false) {
  await mkdir(tlsDir(), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, text, { mode: secret ? 0o600 : 0o644 });
  await rename(temp, file);
  if (secret) await chmod(file, 0o600).catch(() => undefined);
}

function info(certText: string, keyText: string): CertInfo {
  const found = inspect(certText, keyText);
  const cert = new X509Certificate(certText);
  return {
    names: found.names,
    subject: found.subject,
    issuer: found.issuer,
    selfSigned: found.selfSigned,
    from: found.from.toISOString(),
    until: found.until.toISOString(),
    days: found.days,
    fingerprint: cert.fingerprint256,
    chain: (certText.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length,
  };
}

/** Fingerprint of the certificate the server serves now (the start script keeps it in NITRO_SSL_CERT). */
function activeFingerprint(): string | null {
  const pem = process.env.NITRO_SSL_CERT;
  if (!pem || !pem.includes("BEGIN CERTIFICATE")) return null;
  try {
    return new X509Certificate(pem).fingerprint256;
  } catch {
    return null;
  }
}

/** This server's own names and addresses, offered as the names for a new certificate. */
export function suggestedNames(): string[] {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((item) => item && !item.internal && item.family === "IPv4")
    .map((item) => item!.address);
  return [hostname().toLowerCase(), ...ips];
}

async function hasOpenssl(): Promise<boolean> {
  return new Promise((resolve) =>
    execFile("openssl", ["version"], { timeout: 5000, windowsHide: true }, (err) => resolve(!err)),
  );
}

export async function httpsStatus(): Promise<HttpsStatus> {
  let installed: CertInfo | null = null;
  let installedError: string | null = null;
  if (existsSync(certPath()) || existsSync(keyPath())) {
    try {
      installed = info(
        await readFile(certPath(), "utf8"),
        readKey(await readFile(keyPath(), "utf8"), process.env.PORTBEE_TLS_PASSPHRASE),
      );
    } catch (err) {
      installedError = err instanceof Error ? err.message : String(err);
    }
  }
  let request: HttpsStatus["request"] = null;
  if (existsSync(requestCsr())) {
    const csr = await readFile(requestCsr(), "utf8");
    request = {
      csr,
      names: (await readFile(path.join(tlsDir(), "request-names.txt"), "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean),
    };
  }
  const active = activeFingerprint();
  const serving = Boolean(process.env.NITRO_SSL_CERT);
  return {
    serving,
    port: Number(process.env.PORT) || null,
    installed,
    installedError,
    inUse: Boolean(installed && active && installed.fingerprint === active),
    restartNeeded: serving ? !installed : Boolean(installed),
    managedElsewhere: Boolean(process.env.PORTBEE_TLS_CERT),
    request,
    suggested: suggestedNames(),
    openssl: await hasOpenssl(),
    windows: process.platform === "win32",
  };
}

/** Makes and installs a self-signed certificate for `names`. */
export async function makeSelfSigned(names: string[], days: number): Promise<CertInfo> {
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Choose 1 to 3650 days.");
  const { key, cert } = selfSigned(cleanNames(names), days);
  await save(keyPath(), key, true);
  await save(certPath(), cert);
  return info(cert, key);
}

/** A key (kept on this server) and a signing request for a CA such as GoDaddy, DigiCert or your company CA. */
export async function makeRequest(names: string[]): Promise<{ csr: string; names: string[] }> {
  const list = cleanNames(names);
  const { key, csr } = signingRequest(list);
  await save(requestKey(), key, true);
  await save(requestCsr(), csr);
  await save(path.join(tlsDir(), "request-names.txt"), `${list.join("\n")}\n`);
  return { csr, names: list };
}

export async function cancelRequest(): Promise<void> {
  for (const file of [requestKey(), requestCsr(), path.join(tlsDir(), "request-names.txt")])
    await rm(file, { force: true });
}

/** The certificate blocks of a file, in order (text around them, as some CAs add, is dropped). */
function certBlocks(text: string): string[] {
  return text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

/**
 * Installs a certificate bought or issued elsewhere. `cert` is the server certificate (it may
 * already hold the chain); `chain` the CA's bundle of intermediates (GoDaddy: gd_bundle…crt). The
 * key is the one from "Create a request" unless one is given. The server certificate goes first,
 * whatever order the files were in.
 */
export async function importCert(input: {
  cert: string;
  chain?: string;
  key?: string;
  passphrase?: string;
}): Promise<CertInfo> {
  const blocks = [...certBlocks(input.cert), ...certBlocks(input.chain ?? "")];
  if (!blocks.length)
    throw new Error(
      "No certificate in the file (it should contain -----BEGIN CERTIFICATE-----). A .pfx or .p12 file goes in the .pfx box.",
    );
  const fromRequest = !input.key?.trim();
  if (fromRequest && !existsSync(requestKey())) {
    throw new Error(
      "Add the private key too: no request was created here, so this server doesn't have its key.",
    );
  }
  const key = readKey(
    fromRequest ? await readFile(requestKey(), "utf8") : input.key!,
    input.passphrase || null,
  );
  // The server certificate is the one that matches the key; the rest are the chain, kept in order.
  const own = blocks.findIndex((block) =>
    new X509Certificate(block).checkPrivateKey(createPrivateKey(key)),
  );
  if (own < 0) {
    throw new Error(
      fromRequest
        ? "That certificate wasn't issued for the request made here (the keys don't match)."
        : "The certificate and the key don't belong together.",
    );
  }
  const unique = [...new Set([blocks[own], ...blocks.filter((_, index) => index !== own)])];
  const cert = `${unique.join("\n")}\n`;
  const found = info(cert, key);
  if (found.days < 0) throw new Error(`That certificate expired on ${found.until.slice(0, 10)}.`);
  await save(keyPath(), key, true);
  await save(certPath(), cert);
  if (fromRequest) await cancelRequest();
  return found;
}

/** Installs a .pfx/.p12 bundle (Windows and many firewalls export these). Needs openssl on this server. */
export async function importPfx(pfx: Buffer, passphrase: string): Promise<CertInfo> {
  if (!(await hasOpenssl())) {
    throw new Error(
      "Opening a .pfx needs openssl, which this server doesn't have. On any computer with openssl run: openssl pkcs12 -in file.pfx -nokeys -out cert.pem and openssl pkcs12 -in file.pfx -nocerts -nodes -out key.pem, then use the certificate and key boxes.",
    );
  }
  await mkdir(tlsDir(), { recursive: true });
  const file = path.join(tlsDir(), `.import-${process.pid}.pfx`);
  await writeFile(file, pfx, { mode: 0o600 });
  // The passphrase goes through the environment, not the command line, so other users can't see it.
  const once = (extra: string[]) =>
    new Promise<string>((resolve, reject) =>
      execFile(
        "openssl",
        ["pkcs12", "-in", file, "-nodes", "-passin", "env:PORTBEE_PFX_PASS", ...extra],
        {
          env: { ...process.env, PORTBEE_PFX_PASS: passphrase },
          timeout: 15000,
          windowsHide: true,
        },
        (err, out, stderr) =>
          err
            ? reject(
                Object.assign(
                  new Error(
                    /mac verify|invalid password|bad decrypt/i.test(stderr)
                      ? "The .pfx password is wrong."
                      : `openssl could not open the file: ${stderr.trim() || err.message}`,
                  ),
                  { stderr },
                ),
              )
            : resolve(out),
      ),
    );
  // Files exported by older Windows use RC2, which OpenSSL 3 opens only with -legacy.
  let legacy = false;
  const run = async (extra: string[]) => {
    try {
      return await once(legacy ? ["-legacy", ...extra] : extra);
    } catch (err) {
      if (legacy || !/unsupported|RC2|legacy/i.test(String((err as { stderr?: string }).stderr)))
        throw err;
      legacy = true;
      return once(["-legacy", ...extra]);
    }
  };
  try {
    const cert = (await run(["-nokeys", "-clcerts"])) + (await run(["-nokeys", "-cacerts"]));
    const key = await run(["-nocerts"]);
    return await importCert({ cert, key });
  } finally {
    await rm(file, { force: true });
  }
}

/** Removes the certificate: PortBee serves plain HTTP again after a restart. */
export async function removeCert(): Promise<void> {
  await rm(certPath(), { force: true });
  await rm(keyPath(), { force: true });
}
