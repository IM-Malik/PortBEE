import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import tls from "node:tls";

const dir = await mkdtemp(path.join(tmpdir(), "renewals-"));
process.chdir(dir);

const { makeCert, rsaKeys, ecKeys } = await import("./test-certs.ts");
const logic = await import("./logic.ts");
const { readCertificate, parseSite, fetchSiteCertificate, PrivateKeyRefused } =
  await import("./cert.server.ts");
const { checkPrivateKey } = await import("./keycheck.ts");
const store = await import("./store.server.ts");
const alerts = await import("./alerts.server.ts");
const { FREE_LIMITS } = await import("../edition.ts");

const rsa = rsaKeys();
const otherRsa = rsaKeys();
const ec = ecKeys();
const rsaPem = makeCert({
  keys: rsa,
  cn: "vpn.example.test",
  dns: ["vpn.example.test", "remote.example.test"],
  ips: [[10, 0, 0, 5]],
  days: 400,
});
const ecPem = makeCert({ keys: ec, cn: "ec.example.test", days: 20 });

test("dates, steps and day counts", () => {
  const now = new Date(2026, 9, 28, 15, 0);
  assert.equal(logic.today(now), "2026-10-28");
  assert.equal(logic.daysLeft("2026-10-28", now), 0);
  assert.equal(logic.daysLeft("2026-11-04", now), 7);
  assert.equal(logic.daysLeft("2026-10-27", now), -1);
  assert.equal(logic.levelFor(-1), "expired");
  assert.equal(logic.levelFor(0), "week");
  assert.equal(logic.levelFor(7), "week");
  assert.equal(logic.levelFor(8), "month");
  assert.equal(logic.levelFor(90), "quarter");
  assert.equal(logic.levelFor(91), "ok");
  assert.equal(logic.isDate("2026-02-30"), false);
  assert.equal(logic.webhookKind("https://hooks.slack.com/services/A/B/C"), "slack");
  assert.equal(logic.webhookKind("https://contoso.webhook.office.com/webhookb2/x"), "teams");
  assert.equal(
    logic.webhookKind("https://prod-12.westeurope.logic.azure.com:443/workflows/x"),
    "teams",
  );
  assert.equal(logic.webhookKind("https://example.com/hook"), "other");
});

test("spreadsheet dates in the formats people use", () => {
  assert.equal(logic.readDate("2027-03-01"), "2027-03-01");
  assert.equal(logic.readDate("01/03/2027", "dmy"), "2027-03-01");
  assert.equal(logic.readDate("03/01/2027", "mdy"), "2027-03-01");
  assert.equal(logic.readDate("1-Mar-2027"), "2027-03-01");
  assert.equal(logic.readDate("March 1, 2027"), "2027-03-01");
  assert.equal(logic.readDate("46447"), "2027-03-01"); // Excel's day number
  assert.equal(logic.readDate("31/02/2027"), null);
  assert.equal(logic.guessDateOrder(["25/12/2026", "01/02/2027"]), "dmy");
  assert.equal(logic.guessDateOrder(["12/25/2026"]), "mdy");
  assert.equal(logic.guessDateOrder(["01/02/2027"]), null);
});

test("license import maps headers, reads rows and explains bad ones", () => {
  const rows = logic.parseCsv(
    'Product;Serial Number;Contract No;End Date;Reseller;Type\n"FortiCare 24x7";FG100F1;C-1;25/12/2026;Acme IT;support\nDNA Advantage;FCW1;;31/01/2027;acme it;\n;X;;01/01/2027;;\nBroken;Y;;someday;;\n',
  );
  const result = logic.readLicenseRows(rows);
  assert.equal(result.order, "dmy");
  assert.equal(result.orderGuessed, true);
  assert.deepEqual(
    result.rows.map((row) => [row.line, row.item.name, row.item.expires, row.problem]),
    [
      [2, "FortiCare 24x7", "2026-12-25", null],
      [3, "DNA Advantage", "2027-01-31", null],
      [4, "", "2027-01-01", "No product name"],
      [
        5,
        "Broken",
        "",
        'Can\'t read the end date "someday" (write "Never" for one that doesn\'t expire)',
      ],
    ],
  );
  assert.equal(result.rows[0].item.serial, "FG100F1");
  assert.equal(result.rows[0].item.company, "Acme IT");
  assert.equal(result.rows[0].item.kind, "support");
  const quoted = logic.parseCsv('a,b\n"x, y","say ""hi""\nline two"\n');
  assert.deepEqual(quoted[1], ["x, y", 'say "hi"\nline two']);
});

test("a public certificate is read; a chain picks the server's own", () => {
  const { details, others } = readCertificate(Buffer.from(rsaPem));
  assert.equal(others, 0);
  assert.equal(details.commonName, "vpn.example.test");
  assert.deepEqual(details.names, ["vpn.example.test", "remote.example.test", "10.0.0.5"]);
  assert.equal(details.keyLabel, "RSA 2048");
  assert.equal(details.selfSigned, true);
  assert.equal(details.serial, "012345");
  assert.match(details.expires, /^\d{4}-\d{2}-\d{2}$/);
  // Binary (DER) works too.
  const der = Buffer.from(rsaPem.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
  assert.equal(readCertificate(der).details.fingerprint, details.fingerprint);
  // Two in one file.
  assert.equal(readCertificate(Buffer.from(rsaPem + ecPem)).others, 1);
});

test("anything with a private key in it is refused", () => {
  const key = rsa.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  assert.throws(() => readCertificate(Buffer.from(rsaPem + key)), PrivateKeyRefused);
  assert.throws(() => readCertificate(Buffer.from(key)), PrivateKeyRefused);
  const sec1 = ec.privateKey.export({ type: "sec1", format: "pem" }) as string;
  assert.throws(() => readCertificate(Buffer.from(sec1)), PrivateKeyRefused);
  assert.throws(
    () =>
      readCertificate(
        Buffer.from("-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----"),
      ),
    /request/,
  );
  assert.throws(() => readCertificate(Buffer.from([1, 2, 3, 4])), /pfx/);
});

test("private key check: matching, wrong and unreadable keys", () => {
  const pub = readCertificate(Buffer.from(rsaPem)).details.publicKey;
  const ecPub = readCertificate(Buffer.from(ecPem)).details.publicKey;
  const pem = (key: typeof rsa.privateKey, type: "pkcs8" | "pkcs1" | "sec1") =>
    key.export({ type, format: "pem" }) as string;
  assert.equal(checkPrivateKey({ text: pem(rsa.privateKey, "pkcs8") }, pub).result, "match");
  assert.equal(checkPrivateKey({ text: pem(rsa.privateKey, "pkcs1") }, pub).result, "match");
  const der = new Uint8Array(rsa.privateKey.export({ type: "pkcs8", format: "der" }));
  assert.equal(checkPrivateKey({ bytes: der, text: "" }, pub).result, "match");
  const wrong = checkPrivateKey({ text: pem(otherRsa.privateKey, "pkcs8") }, pub);
  assert.equal(wrong.result, "mismatch");
  assert.equal(checkPrivateKey({ text: pem(ec.privateKey, "sec1") }, ecPub).result, "match");
  assert.equal(checkPrivateKey({ text: pem(ec.privateKey, "pkcs8") }, ecPub).result, "match");
  const crossed = checkPrivateKey({ text: pem(ec.privateKey, "sec1") }, pub);
  assert.equal(crossed.result, "mismatch");
  if (crossed.result === "mismatch")
    assert.match(crossed.message, /EC P-256 key; the certificate has an RSA 2048/);
  const locked = rsa.privateKey.export({
    type: "pkcs8",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "secret",
  }) as string;
  assert.equal(checkPrivateKey({ text: locked }, pub).result, "cannot");
  assert.equal(checkPrivateKey({ text: rsaPem }, pub).result, "cannot");
  assert.equal(checkPrivateKey({ text: "hello" }, pub).result, "cannot");
});

test("site check reads the certificate a TLS server shows", async () => {
  const key = rsa.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const server = tls.createServer({ key, cert: rsaPem }, (socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const result = await fetchSiteCertificate("127.0.0.1", port);
    assert.equal(result.details.commonName, "vpn.example.test");
    assert.equal(result.trusted, false);
    assert.match(result.problem ?? "", /Self-signed/);
    await assert.rejects(fetchSiteCertificate("127.0.0.1", 1), /refused/);
  } finally {
    server.close();
  }
  assert.deepEqual(parseSite("https://vpn.example.test:8443/login"), {
    host: "vpn.example.test",
    port: 8443,
  });
  assert.deepEqual(parseSite("10.0.0.5"), { host: "10.0.0.5", port: 443 });
  assert.throws(() => parseSite("bad host"), /hostname/);
});

test("saving: the certificate's own date wins, the free limit holds, companies unlink", async () => {
  const limits = { ...FREE_LIMITS, renewals: 2 };
  const { item } = await store.saveCert(
    {
      name: "",
      appliesTo: "Remote access VPN",
      installedOn: "FortiGate HQ",
      expires: "2000-01-01",
      issuer: "typed",
      companyId: null,
      notes: "",
      pem: rsaPem,
      site: null,
      keepDetails: false,
    },
    limits,
  );
  assert.equal(item.name, "vpn.example.test");
  assert.notEqual(item.expires, "2000-01-01");
  assert.equal(item.issuer, "vpn.example.test");
  const { data } = await store.saveCompany({
    name: "Acme IT",
    contact: "Sara",
    email: "sara@acme.test",
    phone: "",
    website: "",
    account: "C-77",
    address: "",
    notes: "",
  });
  const acme = data.companies[0].id;
  await store.saveLicense(
    {
      name: "FortiCare",
      kind: "support",
      vendor: "Fortinet",
      appliesTo: "HQ",
      serial: "FG1",
      contract: "",
      quantity: "",
      starts: "",
      expires: "2027-01-01",
      companyId: acme,
      notes: "",
    },
    limits,
  );
  await assert.rejects(
    store.saveLicense(
      {
        name: "One more",
        kind: "support",
        vendor: "",
        appliesTo: "",
        serial: "",
        contract: "",
        quantity: "",
        starts: "",
        expires: "2027-01-01",
        companyId: null,
        notes: "",
      },
      limits,
    ),
    /allows up to 2 certificates and licenses/,
  );
  await assert.rejects(
    store.saveCompany({
      name: "acme it",
      contact: "",
      email: "",
      phone: "",
      website: "",
      account: "",
      address: "",
      notes: "",
    }),
    /already/,
  );
  const after = await store.removeCompany(acme);
  assert.equal(after.data.licenses[0].companyId, null);
  assert.equal(await store.renewalCount(), 2);
  // Editing keeps the uploaded certificate when no new one is given.
  const edited = await store.saveCert(
    {
      id: item.id,
      name: "VPN",
      appliesTo: "VPN",
      installedOn: "",
      expires: "",
      issuer: "",
      companyId: null,
      notes: "",
      pem: null,
      site: null,
      keepDetails: true,
    },
    limits,
  );
  assert.equal(edited.item.details?.fingerprint, item.details?.fingerprint);
  // Nothing private reaches the data file.
  assert.doesNotMatch(await readFile(path.join(dir, "data", "renewals.json"), "utf8"), /PRIVATE/);
});

test("import links company names and stops at the limit", async () => {
  await store.removeLicense((await store.loadRenewals()).licenses[0].id);
  const rows = logic.readLicenseRows(
    logic.parseCsv(
      "Product,End,Renew with\nA,2027-01-01,New Co\nB,2027-01-02,new co\nC,2027-01-03,\n",
    ),
  ).rows;
  const result = await store.importLicenses(rows, { ...FREE_LIMITS, renewals: 3 });
  assert.equal(result.added, 2);
  assert.equal(result.newCompanies, 1);
  assert.deepEqual(result.skipped, [{ line: 4, reason: "Over the Community edition limit of 3" }]);
  const data = await store.loadRenewals();
  assert.equal(new Set(data.licenses.map((item) => item.companyId)).size, 1);
});

test("alerts go out once per step and start over after a renewal", async () => {
  const now = new Date(2026, 9, 28, 9, 0);
  const data = {
    certs: [],
    companies: [
      {
        id: "c1",
        name: "Acme IT",
        contact: "",
        email: "",
        phone: "",
        website: "",
        account: "",
        address: "",
        notes: "",
        updated: "",
      },
    ],
    licenses: [
      {
        id: "l1",
        name: "FortiCare",
        kind: "support" as const,
        vendor: "",
        appliesTo: "HQ",
        serial: "",
        contract: "",
        quantity: "",
        starts: "",
        expires: "2026-11-20",
        companyId: "c1",
        notes: "",
        updated: "",
      },
      {
        id: "l2",
        name: "Far away",
        kind: "support" as const,
        vendor: "",
        appliesTo: "",
        serial: "",
        contract: "",
        quantity: "",
        starts: "",
        expires: "2028-01-01",
        companyId: null,
        notes: "",
        updated: "",
      },
    ],
  };
  const first = alerts.dueAlerts(data, {}, now);
  assert.deepEqual(
    first.lines.map((line) => [line.name, line.level, line.company]),
    [["FortiCare", "month", "Acme IT"]],
  );
  assert.equal(alerts.dueAlerts(data, first.next, now).lines.length, 0);
  const later = alerts.dueAlerts(data, first.next, new Date(2026, 10, 15, 9, 0));
  assert.deepEqual(
    later.lines.map((line) => line.level),
    ["week"],
  );
  const renewed = { ...data, licenses: [{ ...data.licenses[0], expires: "2027-11-20" }] };
  const after = alerts.dueAlerts(renewed, later.next, new Date(2026, 10, 15, 9, 0));
  assert.equal(after.lines.length, 0);
  assert.deepEqual(after.next, {});
  const teams = alerts.webhookBody("teams", "T", first.lines, "") as {
    attachments: { content: { type: string } }[];
  };
  assert.equal(teams.attachments[0].content.type, "AdaptiveCard");
  const slack = alerts.webhookBody("slack", "T", first.lines, "") as { text: string };
  assert.match(slack.text, /\*30 days\* · License: FortiCare \(HQ\)/);
});

test("the webhook is stored encrypted and a test message posts", async () => {
  const received: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push(body);
      res.writeHead(req.url === "/fail" ? 400 : 200).end(req.url === "/fail" ? "bad hook" : "ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  alerts.allowLocalWebhooksForTests(true);
  try {
    const info = await alerts.setWebhook(`${base}/hook?token=SECRET123`);
    assert.equal(info.configured, true);
    assert.equal(info.kind, "other");
    assert.doesNotMatch(
      await readFile(path.join(dir, "data", "renewal-alerts.json"), "utf8"),
      /SECRET123/,
    );
    await alerts.sendTest();
    assert.match(received[0], /PortBee test/);
    await alerts.setWebhook(`${base}/fail`);
    await assert.rejects(alerts.sendTest(), /answered 400: bad hook/);
    assert.match((await alerts.alertInfo()).lastError ?? "", /400/);
    assert.throws(() => alerts.checkWebhookUrl("ftp://x"), /https/);
    // Teams and Slack alerts are Pro: without a license nothing due is sent.
    assert.equal((await alerts.alertInfo()).on, false);
    await alerts.setWebhook(`${base}/hook`);
    await store.saveLicense(
      {
        name: "Ends soon",
        kind: "support",
        vendor: "",
        appliesTo: "",
        serial: "",
        contract: "",
        quantity: "",
        starts: "",
        expires: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10),
        companyId: null,
        notes: "",
      },
      { ...FREE_LIMITS, renewals: null },
    );
    assert.ok(
      alerts.dueAlerts(await store.loadRenewals(), {}, new Date()).lines.length > 0,
      "something is due",
    );
    const before = received.length;
    assert.equal(await alerts.sendDueAlerts(), 0);
    assert.equal(received.length, before, "no message posted");
  } finally {
    server.close();
    alerts.allowLocalWebhooksForTests(false);
  }
});

test("website banner: what has expired or ends within the window, nearest first", async () => {
  const { renewalNotice } = await import("./logic.ts");
  const now = new Date("2026-11-16T12:00:00");
  const certs = [
    { id: "c1", name: "vpn.corp", expires: "2026-11-20" },
    { id: "c2", name: "old.corp", expires: "2026-11-01" },
    { id: "c3", name: "far.corp", expires: "2027-06-01" },
  ];
  const licenses = [{ id: "l1", name: "FortiCare", expires: "2026-12-10" }];
  const notice = renewalNotice(certs, licenses, { on: true, days: 30 }, now)!;
  assert.deepEqual(notice.expired, { certificates: 1, licenses: 0 });
  assert.deepEqual(notice.soon, { certificates: 1, licenses: 1 });
  assert.equal(notice.nearest, 4);
  assert.deepEqual(
    notice.items.map((item) => item.name),
    ["old.corp", "vpn.corp", "FortiCare"],
  );
  assert.equal(renewalNotice(certs, licenses, { on: false, days: 30 }, now), null, "turned off");
  assert.equal(renewalNotice([certs[2]], [], { on: true, days: 30 }, now), null, "nothing close");
  // The key only changes at a step (30, 7, expired), so a dismissed banner stays dismissed day to day.
  const tomorrow = renewalNotice(
    certs,
    licenses,
    { on: true, days: 30 },
    new Date("2026-11-17T12:00:00"),
  )!;
  assert.equal(tomorrow.key, notice.key);
  const later = renewalNotice(
    certs,
    licenses,
    { on: true, days: 30 },
    new Date("2026-11-21T12:00:00"),
  )!;
  assert.notEqual(later.key, notice.key, "vpn.corp expired: the banner comes back");
});

test("never expires: no alerts, no banner, sorted last, and readable from a spreadsheet", async () => {
  const { byExpiry, daysLeft, levelFor, readLicenseRows, renewalNotice } =
    await import("./logic.ts");
  const { dueAlerts } = await import("./alerts.server.ts");
  const now = new Date("2026-11-16T12:00:00");
  assert.equal(daysLeft("", now), Number.POSITIVE_INFINITY);
  assert.equal(levelFor(daysLeft("", now)), "ok");
  const list = [{ expires: "" }, { expires: "2027-01-01" }, { expires: "2026-12-01" }].sort(
    byExpiry,
  );
  assert.deepEqual(
    list.map((item) => item.expires),
    ["2026-12-01", "2027-01-01", ""],
  );
  const cert = {
    id: "c",
    name: "root CA",
    appliesTo: "",
    installedOn: "",
    expires: "",
    issuer: "",
    companyId: null,
    notes: "",
    details: null,
    site: null,
    lastCheck: null,
    updated: "",
  };
  assert.equal(renewalNotice([cert], [], { on: true, days: 90 }, now), null, "no banner");
  assert.equal(
    dueAlerts({ certs: [cert], licenses: [], companies: [] }, {}, now).lines.length,
    0,
    "no alert",
  );
  const sheet = readLicenseRows(
    [
      ["Product", "End"],
      ["Windows Server", "Perpetual"],
      ["Office", "Never"],
      ["Bad", "soon-ish"],
    ],
    {},
  );
  assert.deepEqual(
    sheet.rows.map((row) => [row.item.expires, row.problem]),
    [
      ["", null],
      ["", null],
      ["", 'Can\'t read the end date "soon-ish" (write "Never" for one that doesn\'t expire)'],
    ],
  );
});
