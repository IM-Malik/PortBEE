import { Client, type ConnectConfig } from "ssh2";
import {
  fingerprintOf,
  HostKeyChangedError,
  loadHostKeys,
  noteChangedKey,
  rememberHostKey,
} from "./host-keys.server.ts";

/** Used only when the switch rejects the normal handshake. Older Cisco still needs these. */
export const switchAlgorithms: NonNullable<ConnectConfig["algorithms"]> = {
  kex: [
    "curve25519-sha256",
    "curve25519-sha256@libssh.org",
    "ecdh-sha2-nistp256",
    "ecdh-sha2-nistp384",
    "ecdh-sha2-nistp521",
    "diffie-hellman-group-exchange-sha256",
    "diffie-hellman-group14-sha256",
    "diffie-hellman-group16-sha512",
    "diffie-hellman-group18-sha512",
    "diffie-hellman-group-exchange-sha1",
    "diffie-hellman-group14-sha1",
    "diffie-hellman-group1-sha1",
  ],
  serverHostKey: [
    "ssh-ed25519",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
    "rsa-sha2-512",
    "rsa-sha2-256",
    "ssh-rsa",
    "ssh-dss",
  ],
  cipher: [
    "aes128-gcm@openssh.com",
    "aes256-gcm@openssh.com",
    "aes128-ctr",
    "aes192-ctr",
    "aes256-ctr",
    "aes128-cbc",
    "aes192-cbc",
    "aes256-cbc",
    "3des-cbc",
  ],
};

/**
 * How long a switch may take to accept the sign-in, once it has answered. Switches that ask RADIUS
 * or TACACS+ first, and fall back to a local user when those don't answer, can take 15-30 seconds.
 * PORTBEE_SSH_LOGIN_TIMEOUT (seconds) changes it.
 */
export function loginTimeoutMs(): number {
  const seconds = Number(process.env.PORTBEE_SSH_LOGIN_TIMEOUT);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 30_000;
}

/** The error when the device answered but took too long to accept the sign-in. Shown as it is. */
export function loginTooSlow(loginTimeout: number): string {
  return `The device answered but took longer than ${Math.round(loginTimeout / 1000)} seconds to accept the sign-in. If it checks RADIUS or TACACS+ before its local users, make sure those servers answer (or set PORTBEE_SSH_LOGIN_TIMEOUT to wait longer).`;
}

/**
 * Two waits: `connectTimeout` to reach the switch and agree on encryption (an unreachable or
 * switched-off switch fails this quickly), then `loginTimeout` for it to accept the sign-in.
 */
function connectOnce(
  host: string,
  username: string,
  password: string,
  connectTimeout: number,
  loginTimeout: number,
  algorithms?: ConnectConfig["algorithms"],
  knownKey: string | null = null,
): Promise<Client> {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    // The device's key is checked before the login is sent (S-2): a different key stops here.
    let refused: HostKeyChangedError | null = null;
    let seenKey: string | null = null;
    const hostVerifier = (key: Buffer) => {
      seenKey = fingerprintOf(key);
      if (knownKey && seenKey !== knownKey) {
        refused = new HostKeyChangedError(host, knownKey, seenKey);
        void noteChangedKey(host, seenKey).catch(() => undefined);
        return false;
      }
      return true;
    };
    const fail = (message: string) => () => {
      conn.end();
      reject(new Error(message));
    };
    let timer = setTimeout(fail("Timed out"), connectTimeout);
    // The switch answered and the encryption is agreed: now it checks the sign-in.
    conn.on("handshake", () => {
      clearTimeout(timer);
      timer = setTimeout(fail(loginTooSlow(loginTimeout)), loginTimeout);
    });
    conn.on("ready", () => {
      clearTimeout(timer);
      // First connection to this device: remember its key.
      if (!knownKey && seenKey) void rememberHostKey(host, seenKey).catch(() => undefined);
      resolve(conn);
    });
    conn.on("error", (error) => {
      clearTimeout(timer);
      conn.end();
      reject(refused ?? error);
    });
    // PORTBEE_SSH_PORT exists only so the tests can talk to a fake switch.
    // ssh2's own limit covers both waits; ours above say which one ran out.
    conn.connect({
      host,
      port: Number(process.env.PORTBEE_SSH_PORT) || 22,
      username,
      password,
      readyTimeout: connectTimeout + loginTimeout + 1000,
      algorithms,
      hostVerifier,
    });
  });
}

/**
 * The older methods are offered only when the device and PortBee share no algorithm. Never after a
 * changed host key, a refused login or a timeout: something in the middle could otherwise fail the
 * first attempt on purpose to make PortBee fall back to weak encryption (S-2).
 */
function needsLegacy(error: unknown): boolean {
  if (error instanceof HostKeyChangedError) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /no matching|00000000/i.test(message);
}

/**
 * Try a normal handshake first. Fall back to older Cisco methods only if that fails.
 * `connectTimeout` is how long to wait for the switch to answer; the sign-in then gets
 * `loginTimeout` (30 s by default, see loginTimeoutMs).
 */
export async function connectSwitch(
  host: string,
  username: string,
  password: string,
  connectTimeout = 8000,
  loginTimeout = loginTimeoutMs(),
): Promise<Client> {
  const knownKey = (await loadHostKeys())[host]?.fingerprint ?? null;
  try {
    return await connectOnce(
      host,
      username,
      password,
      connectTimeout,
      loginTimeout,
      undefined,
      knownKey,
    );
  } catch (error) {
    if (!needsLegacy(error)) throw error;
    return await connectOnce(
      host,
      username,
      password,
      connectTimeout,
      loginTimeout,
      switchAlgorithms,
      knownKey,
    );
  }
}
