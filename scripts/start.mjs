#!/usr/bin/env node
/**
 * Runs the production server built by `npm run build`.
 *
 *   npm start                      listens on 0.0.0.0:8080 (HTTP)
 *   PORT=443 HOST=10.0.0.5 npm start
 *
 * HTTPS: with a certificate in data/tls/ (see `npm run cert`), or PORTBEE_TLS_CERT and
 * PORTBEE_TLS_KEY pointing at PEM files, it serves HTTPS instead, on 8443 unless PORT is set,
 * and answers plain HTTP on 8080 (or PORTBEE_HTTP_PORT; "off" for none) with a redirect. Plain
 * HTTP sent to the HTTPS port itself (http://…:8443, or whatever PORT is) gets the same redirect.
 *
 * Run it from the PortBee folder: the data folder (users, backups, license) is created there.
 */
import "./legacy-env.mjs";
import { existsSync, readFileSync, watchFile } from "node:fs";
import { createServer } from "node:http";
import { hostname, networkInterfaces } from "node:os";
import http2 from "node:http2";
import https, { request } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { checkDataOwner } from "./data-owner.mjs";
import { certPath, inspect, keyPath, loadTls, readKey } from "./tls/load.mjs";

const entry = path.resolve(".output/server/index.mjs");
if (!existsSync(entry)) {
  console.error("No production build yet. Run: npm run build");
  process.exit(1);
}

// Before anything is read or saved: files owned by another user (a start with sudo) stop PortBee
// with the command that fixes them, and a start with sudo in a normal user's folder is refused.
checkDataOwner();

let tls = null;
try {
  tls = loadTls();
} catch (err) {
  // A certificate is set up but unusable: say why and stop, rather than quietly serving plain HTTP.
  console.error(`HTTPS is set up but can't start: ${err instanceof Error ? err.message : err}`);
  console.error(
    "Fix or remove the files in data/tls (or PORTBEE_TLS_CERT / PORTBEE_TLS_KEY), then start again.",
  );
  process.exit(1);
}

// Running as root gives every bug the whole server. Say so (audit S-3): the installer sets up the
// limited portbee user instead.
if (typeof process.getuid === "function" && process.getuid() === 0) {
  console.warn(
    "Warning: PortBee is running as root. Install it to run as its own limited user instead: sudo ./scripts/install/install.sh (see README, Install on a server).",
  );
}

const portGiven = Boolean(process.env.PORT);
process.env.NODE_ENV = "production";
process.env.PORT ??= tls ? "8443" : "8080";
process.env.HOST ??= "0.0.0.0";

if (tls) {
  // The server reads these itself; the key is passed decrypted, in this process only.
  process.env.NITRO_SSL_CERT = tls.cert;
  process.env.NITRO_SSL_KEY = tls.key;
  const { info } = tls;
  console.log(
    `HTTPS with ${tls.certFile}: for ${info.names.join(", ") || info.subject}, ${info.selfSigned ? "self-signed" : `issued by ${info.issuer}`}, valid to ${info.until.toISOString().slice(0, 10)}.`,
  );
  if (info.days < 0)
    console.warn(
      `  The certificate EXPIRED ${-info.days} days ago: browsers will refuse it. Renew it (npm run cert).`,
    );
  else if (info.days <= 30)
    console.warn(`  The certificate expires in ${info.days} days. Renew it soon (npm run cert).`);
}

const port = Number(process.env.PORT);
const loopback = ["0.0.0.0", "::", ""].includes(process.env.HOST ?? "")
  ? "127.0.0.1"
  : process.env.HOST;

/**
 * Answers a plain-HTTP request with a redirect to the same page over HTTPS, on PortBee's HTTPS port.
 * @type {import("node:http").RequestListener}
 */
let redirectToHttps = (_req, res) => res.end();
if (tls) {
  // Only names the certificate is for, or this server's addresses, are kept from the request's
  // Host header; anything else goes to the certificate's first name (audit S-32).
  const known = new Set((tls.info.names ?? []).map((name) => String(name).toLowerCase()));
  const ownAddresses = new Set([
    "127.0.0.1",
    "::1",
    "localhost",
    hostname().toLowerCase(),
    ...Object.values(networkInterfaces())
      .flat()
      .map((net) => net?.address?.toLowerCase())
      .filter(Boolean),
  ]);
  const ownName = [...known].find((name) => !name.startsWith("*.")) ?? loopback ?? "localhost";
  redirectToHttps = (req, res) => {
    const asked = (req.headers.host ?? "")
      .replace(/:\d+$/, "")
      .replace(/^\[|\]$/g, "")
      .toLowerCase();
    const wildcard = [...known].some(
      (name) =>
        name.startsWith("*.") &&
        asked.endsWith(name.slice(1)) &&
        !asked.slice(0, -name.length + 1).includes("."),
    );
    const host =
      asked && (known.has(asked) || wildcard || ownAddresses.has(asked))
        ? asked.includes(":")
          ? `[${asked}]`
          : asked
        : ownName;
    const target = `https://${host}${port === 443 ? "" : `:${port}`}${req.url ?? "/"}`;
    res.writeHead(308, { Location: target, "Content-Type": "text/plain" });
    res.end(`PortBee uses HTTPS: ${target}\n`);
  };
}

/** @type {Set<{ setSecureContext: (options: { cert: string; key: string }) => void }>} */
const secureServers = new Set();
if (tls) {
  // Plain HTTP typed at the HTTPS port (http://…:8443) is answered with the same redirect: a TLS
  // connection always starts with a handshake record (first byte 0x16), anything else is plain HTTP.
  const plainOnHttpsPort = createServer(redirectToHttps);
  plainOnHttpsPort.keepAliveTimeout = 1000;
  /** @param {any} server */
  const answerPlainHttp = (server) => {
    const emit = server.emit;
    server.emit = function (/** @type {string} */ event, /** @type {any[]} */ ...args) {
      if (event !== "connection") return emit.call(this, event, ...args);
      const socket = /** @type {import("node:net").Socket} */ (args[0]);
      // A client that connects and says nothing is let go, as the TLS handshake would.
      const quiet = setTimeout(() => socket.destroy(), 30_000);
      const gone = () => {
        clearTimeout(quiet);
        socket.destroy();
      };
      socket.once("error", gone);
      socket.once("end", gone);
      socket.once("data", (chunk) => {
        clearTimeout(quiet);
        socket.pause();
        socket.removeListener("error", gone);
        socket.removeListener("end", gone);
        // Put the bytes back: whichever server takes the connection reads them first.
        socket.unshift(chunk);
        if (chunk[0] === 0x16) emit.call(this, event, ...args);
        else {
          plainOnHttpsPort.emit("connection", socket);
          socket.resume();
        }
      });
      return true;
    };
  };
  // Keep hold of the HTTPS server the app creates, so a new certificate from Settings → HTTPS can be
  // put in place without a restart. Existing connections keep the old one until they close.
  for (const [mod, name] of /** @type {const} */ ([
    [http2, "createSecureServer"],
    [https, "createServer"],
  ])) {
    const original = /** @type {(...args: any[]) => any} */ (mod[name]);
    /** @type {any} */ (mod)[name] = (/** @type {any[]} */ ...args) => {
      const server = original.apply(mod, args);
      secureServers.add(server);
      answerPlainHttp(server);
      return server;
    };
  }
  syncBuiltinESMExports();
}

await import(pathToFileURL(entry).href);

// The server has read its certificate and key. Every program PortBee starts (ping, traceroute,
// rsync, tar, openssl, sudo) would otherwise inherit the decrypted key in its environment
// (audit S-19): kept here instead, for certificate reloads.
const inUse = { cert: process.env.NITRO_SSL_CERT, key: process.env.NITRO_SSL_KEY };
delete process.env.NITRO_SSL_CERT;
delete process.env.NITRO_SSL_KEY;

// Reload the certificate when the files in data/tls/ change (Settings → HTTPS, or `npm run cert`).
if (tls && !process.env.PORTBEE_TLS_CERT) {
  let timer = /** @type {NodeJS.Timeout | undefined} */ (undefined);
  const reload = () => {
    clearTimeout(timer);
    // Wait a moment: the certificate and the key are written one after the other.
    timer = setTimeout(() => {
      try {
        const cert = readFileSync(certPath(), "utf8");
        const key = readKey(readFileSync(keyPath(), "utf8"), process.env.PORTBEE_TLS_PASSPHRASE);
        if (cert === inUse.cert && key === inUse.key) return;
        const info = inspect(cert, key);
        for (const server of secureServers) server.setSecureContext({ cert, key });
        inUse.cert = cert;
        inUse.key = key;
        console.log(
          `HTTPS certificate reloaded: for ${info.names.join(", ") || info.subject}, valid to ${info.until.toISOString().slice(0, 10)}.`,
        );
      } catch (err) {
        // Half-written, removed or not matching: keep serving the one in use.
        if (existsSync(certPath()) && existsSync(keyPath()))
          console.warn(
            `New HTTPS certificate not used: ${err instanceof Error ? err.message : err}`,
          );
      }
    }, 1000);
    timer.unref();
  };
  for (const file of [certPath(), keyPath()]) watchFile(file, { interval: 2000 }, reload).unref();
}

// Plain HTTP on its own port (8080) answers with a redirect to HTTPS too, so old links and typed
// addresses still work.
if (tls) {
  const setting = process.env.PORTBEE_HTTP_PORT ?? (portGiven ? "off" : "8080");
  if (setting !== "off") {
    const httpPort = Number(setting);
    const redirect = createServer(redirectToHttps);
    redirect.on("error", (err) =>
      console.warn(`Plain HTTP redirect not started on port ${httpPort}: ${err.message}`),
    );
    redirect.listen(httpPort, process.env.HOST, () =>
      console.log(`http://…:${httpPort} redirects to https://…:${port}`),
    );
    // Never keep PortBee running on its own: it closes, connections and all, when the server is stopped.
    redirect.unref();
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => {
        redirect.closeAllConnections();
        redirect.close();
      });
    }
  }
}

// Load the server code once at start, so scheduled backups run even if nobody opens PortBee.
setTimeout(() => {
  const host = loopback?.includes(":") ? `[${loopback}]` : loopback;
  if (tls) {
    // Its own certificate may be self-signed or name another host: this call is to itself only.
    request({ host: loopback, port, path: "/api/start", rejectUnauthorized: false }, (res) =>
      res.resume(),
    )
      .on("error", () => undefined)
      .end();
  } else {
    fetch(`http://${host}:${port}/api/start`).catch(() => undefined);
  }
}, 500).unref();
