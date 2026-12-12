import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { CertInfo, HttpsStatus } from "./types";

// Settings → HTTPS. Admins only: the certificate decides who browsers trust to be this server.

const names = z.array(z.string().trim().max(253)).min(1).max(30);
const pemText = z.string().max(200_000);

async function note(action: string, detail: string) {
  const { audit } = await import("../audit/log.server");
  await audit(action, detail);
}

const describe = (cert: CertInfo) =>
  `${cert.names.join(", ")}, until ${cert.until.slice(0, 10)}${cert.selfSigned ? " (self-signed)" : `, from ${cert.issuer}`}`;

export const getHttpsStatus = createServerFn({ method: "GET" }).handler(
  async (): Promise<HttpsStatus> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("https", "view");
    const { httpsStatus } = await import("./https.server");
    return httpsStatus();
  },
);

export const makeSelfSignedCert = createServerFn({ method: "POST" })
  .validator(z.object({ names, days: z.number().int().min(1).max(3650) }))
  .handler(async ({ data }): Promise<HttpsStatus> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("https", "manage");
    const { httpsStatus, makeSelfSigned } = await import("./https.server");
    const cert = await makeSelfSigned(data.names, data.days);
    await note("https.selfsigned", describe(cert));
    return httpsStatus();
  });

export const makeCertRequest = createServerFn({ method: "POST" })
  .validator(z.object({ names }))
  .handler(async ({ data }): Promise<HttpsStatus> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("https", "manage");
    const { httpsStatus, makeRequest } = await import("./https.server");
    const made = await makeRequest(data.names);
    await note("https.request", made.names.join(", "));
    return httpsStatus();
  });

export const cancelCertRequest = createServerFn({ method: "POST" }).handler(
  async (): Promise<HttpsStatus> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("https", "manage");
    const { cancelRequest, httpsStatus } = await import("./https.server");
    await cancelRequest();
    await note("https.request", "cancelled");
    return httpsStatus();
  },
);

export const importHttpsCert = createServerFn({ method: "POST" })
  .validator(
    z.object({ cert: pemText, chain: pemText, key: pemText, passphrase: z.string().max(500) }),
  )
  .handler(async ({ data }): Promise<HttpsStatus> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("https", "manage");
    const { httpsStatus, importCert } = await import("./https.server");
    const cert = await importCert(data);
    await note("https.import", describe(cert));
    return httpsStatus();
  });

export const importHttpsPfx = createServerFn({ method: "POST" })
  .validator(z.object({ pfx: z.string().max(400_000), passphrase: z.string().max(500) }))
  .handler(async ({ data }): Promise<HttpsStatus> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("https", "manage");
    const { httpsStatus, importPfx } = await import("./https.server");
    const cert = await importPfx(Buffer.from(data.pfx, "base64"), data.passphrase);
    await note("https.import", `${describe(cert)} (from .pfx)`);
    return httpsStatus();
  });

export const removeHttpsCert = createServerFn({ method: "POST" }).handler(
  async (): Promise<HttpsStatus> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("https", "manage");
    const { httpsStatus, removeCert } = await import("./https.server");
    await removeCert();
    await note("https.remove", "");
    return httpsStatus();
  },
);
