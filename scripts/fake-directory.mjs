#!/usr/bin/env node
/**
 * A pretend Active Directory over LDAP, for testing directory sign-in without a real domain.
 * It speaks just enough LDAPv3 (bind, search, unbind) and needs no LDAP library.
 *
 *   node scripts/fake-directory.mjs [port]
 *
 * Base DN dc=corp,dc=local. Service account cn=svc-portbee,ou=svc,dc=corp,dc=local / svc-pass.
 * Users (sAMAccountName / password):
 *   sara / sara-ad-pass  in cn=portbee-admins   → admin
 *   omar / omar-ad-pass  in cn=helpdesk         → read-only
 *   zaid / zaid-ad-pass  in no PortBee group    → refused
 * Groups (objectClass group): portbee-admins, helpdesk, network-team, under ou=groups.
 * The Active Directory "groups inside groups" query is understood and answered with no groups.
 */
import net from "node:net";

const BASE = "dc=corp,dc=local";
const ADMINS = `cn=portbee-admins,ou=groups,${BASE}`;
const HELPDESK = `cn=helpdesk,ou=groups,${BASE}`;

/** @type {Record<string, { password: string, attributes: Record<string, string[]> }>} */
const entries = {
  [`cn=svc-portbee,ou=svc,${BASE}`]: {
    password: "svc-pass",
    attributes: { objectClass: ["user"], cn: ["svc-portbee"], sAMAccountName: ["svc-portbee"] },
  },
  [`cn=Sara Ali,ou=people,${BASE}`]: {
    password: "sara-ad-pass",
    attributes: {
      objectClass: ["user"],
      cn: ["Sara Ali"],
      sAMAccountName: ["sara"],
      memberOf: [ADMINS],
    },
  },
  [`cn=Omar Saleh,ou=people,${BASE}`]: {
    password: "omar-ad-pass",
    attributes: {
      objectClass: ["user"],
      cn: ["Omar Saleh"],
      sAMAccountName: ["omar"],
      memberOf: [HELPDESK],
    },
  },
  [ADMINS]: {
    password: "",
    attributes: {
      objectClass: ["top", "group"],
      cn: ["portbee-admins"],
      description: ["PortBee admins"],
    },
  },
  [HELPDESK]: {
    password: "",
    attributes: { objectClass: ["top", "group"], cn: ["helpdesk"], description: ["Help desk"] },
  },
  [`cn=network-team,ou=groups,${BASE}`]: {
    password: "",
    attributes: { objectClass: ["top", "group"], cn: ["network-team"] },
  },
  [`cn=Zaid Noor,ou=people,${BASE}`]: {
    password: "zaid-ad-pass",
    attributes: {
      objectClass: ["user"],
      cn: ["Zaid Noor"],
      sAMAccountName: ["zaid"],
      memberOf: [],
    },
  },
};

const norm = (/** @type {string} */ dn) =>
  dn
    .toLowerCase()
    .replace(/\s*,\s*/g, ",")
    .trim();

// ---- BER (the encoding LDAP uses): tag, length, value -------------------------------------------

/** @typedef {{ tag: number, value: Buffer, children?: Node[] }} Node */

/** Reads one element at `offset`. Returns null if the buffer does not hold all of it yet. */
function readElement(/** @type {Buffer} */ buf, offset = 0) {
  if (buf.length < offset + 2) return null;
  const tag = buf[offset];
  let length = buf[offset + 1];
  let head = 2;
  if (length & 0x80) {
    const bytes = length & 0x7f;
    if (bytes === 0 || bytes > 4 || buf.length < offset + 2 + bytes) return null;
    length = 0;
    for (let i = 0; i < bytes; i++) length = length * 256 + buf[offset + 2 + i];
    head += bytes;
  }
  if (buf.length < offset + head + length) return null;
  const value = buf.subarray(offset + head, offset + head + length);
  return { tag, value, end: offset + head + length };
}

/** Parses a value into its child elements (for constructed types). */
function children(/** @type {Buffer} */ value) {
  /** @type {Node[]} */
  const out = [];
  let offset = 0;
  while (offset < value.length) {
    const el = readElement(value, offset);
    if (!el) throw new Error("bad BER");
    out.push({ tag: el.tag, value: el.value });
    offset = el.end;
  }
  return out;
}

const int = (/** @type {Buffer} */ value) => value.reduce((n, byte) => n * 256 + byte, 0);
const str = (/** @type {Buffer} */ value) => value.toString("utf8");

function encode(/** @type {number} */ tag, /** @type {Buffer} */ value) {
  const len = value.length;
  let head;
  if (len < 0x80) head = Buffer.from([tag, len]);
  else if (len < 0x100) head = Buffer.from([tag, 0x81, len]);
  else if (len < 0x10000) head = Buffer.from([tag, 0x82, len >> 8, len & 0xff]);
  else head = Buffer.from([tag, 0x83, len >> 16, (len >> 8) & 0xff, len & 0xff]);
  return Buffer.concat([head, value]);
}
const seq = (/** @type {number} */ tag, /** @type {Buffer[]} */ parts) =>
  encode(tag, Buffer.concat(parts));
const octets = (/** @type {string} */ text, tag = 0x04) => encode(tag, Buffer.from(text, "utf8"));
function integer(/** @type {number} */ n, tag = 0x02) {
  const bytes = [];
  do {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  } while (n > 0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return encode(tag, Buffer.from(bytes));
}

// ---- LDAP ---------------------------------------------------------------------------------------

/** LDAPResult for a response of the given application tag. */
function result(
  /** @type {number} */ messageId,
  /** @type {number} */ appTag,
  /** @type {number} */ code,
  message = "",
) {
  return seq(0x30, [
    integer(messageId),
    seq(appTag, [integer(code, 0x0a), octets(""), octets(message)]),
  ]);
}

/**
 * Evaluates a search filter (RFC 4511 4.5.1) against an entry. Supports and, or, not, equality,
 * presence; an extensible match (the AD nested-group rule) matches nothing.
 */
/** @returns {boolean} */
function matches(/** @type {Node} */ filter, /** @type {Record<string, string[]>} */ attributes) {
  const values = (/** @type {string} */ name) => {
    const key = Object.keys(attributes).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? attributes[key] : [];
  };
  switch (filter.tag) {
    case 0xa0: // and
      return children(filter.value).every((/** @type {Node} */ child) =>
        matches(child, attributes),
      );
    case 0xa1: // or
      return children(filter.value).some((/** @type {Node} */ child) => matches(child, attributes));
    case 0xa2: // not
      return !matches(children(filter.value)[0], attributes);
    case 0xa3: {
      // equalityMatch
      const [name, value] = children(filter.value).map((child) => str(child.value));
      return values(name).some((item) => item.toLowerCase() === value.toLowerCase());
    }
    case 0xa4: {
      // substrings: type, then [0] initial, [1] any, [2] final
      const [typeNode, partsNode] = children(filter.value);
      const pattern = children(partsNode.value)
        .map((part) => {
          const text = str(part.value)
            .toLowerCase()
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return part.tag === 0x80 ? `^${text}` : part.tag === 0x82 ? `${text}$` : text;
        })
        .join(".*");
      const re = new RegExp(pattern);
      return values(str(typeNode.value)).some((item) => re.test(item.toLowerCase()));
    }
    case 0x87: // present
      return (
        str(filter.value).toLowerCase() === "objectclass" || values(str(filter.value)).length > 0
      );
    default:
      return false;
  }
}

function handle(/** @type {net.Socket} */ socket, /** @type {Node} */ message) {
  const [idNode, op] = children(message.value);
  const id = int(idNode.value);
  if (op.tag === 0x60) {
    // BindRequest: version, name, simple password ([0]).
    const [, nameNode, auth] = children(op.value);
    const dn = norm(str(nameNode.value));
    const password = str(auth.value);
    const entry = Object.entries(entries).find(([key]) => norm(key) === dn);
    const ok =
      (dn === "" && password === "") ||
      (entry && entry[1].password !== "" && entry[1].password === password);
    socket.write(result(id, 0x61, ok ? 0 : 49, ok ? "" : "invalid credentials"));
  } else if (op.tag === 0x42) {
    socket.end(); // UnbindRequest
  } else if (op.tag === 0x63) {
    // SearchRequest: base, scope, deref, sizeLimit, timeLimit, typesOnly, filter, attributes.
    const parts = children(op.value);
    const base = norm(str(parts[0].value));
    const scope = int(parts[1].value);
    const filter = { tag: parts[6].tag, value: parts[6].value };
    const asked = children(parts[7].value).map((child) => str(child.value));
    for (const [dn, entry] of Object.entries(entries)) {
      const inScope = scope === 0 ? norm(dn) === base : norm(dn).endsWith(base);
      if (!inScope || !matches(filter, entry.attributes)) continue;
      // Attribute names are answered as they were asked for, like Active Directory does.
      const attrs = Object.entries(entry.attributes)
        .filter(
          ([name]) =>
            asked.length === 0 || asked.some((a) => a.toLowerCase() === name.toLowerCase()),
        )
        .map(([name, vals]) => {
          const shown = asked.find((a) => a.toLowerCase() === name.toLowerCase()) ?? name;
          return seq(0x30, [
            octets(shown),
            seq(
              0x31,
              vals.map((v) => octets(v)),
            ),
          ]);
        });
      socket.write(seq(0x30, [integer(id), seq(0x64, [octets(dn), seq(0x30, attrs)])]));
    }
    socket.write(result(id, 0x65, 0));
  } else if (op.tag === 0x77) {
    socket.write(result(id, 0x78, 53, "not supported by the test directory")); // ExtendedRequest (StartTLS)
  }
}

/**
 * @param {{ port?: number }} [options]
 * @returns {Promise<{ close: () => void }>}
 */
export function startFakeDirectory({ port = 3389 } = {}) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        for (;;) {
          const el = readElement(buffer);
          if (!el) break;
          buffer = buffer.subarray(el.end);
          handle(socket, { tag: el.tag, value: el.value });
        }
      } catch {
        socket.destroy();
      }
    });
    socket.on("error", () => undefined);
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({
        close: () => {
          for (const socket of sockets) /** @type {net.Socket} */ (socket).destroy();
          server.close();
        },
      }),
    ),
  );
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "")) {
  const port = Number(process.argv[2] ?? 3389);
  await startFakeDirectory({ port });
  console.log(`Fake directory on ldap://127.0.0.1:${port} (base ${BASE})`);
}
