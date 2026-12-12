import { createHash, createHmac } from "node:crypto";
import { checkKey, checkPrefix, type Backend } from "./backend.server.ts";

/**
 * Storage in an S3 bucket: Amazon S3 or any S3-compatible service (MinIO, Wasabi, Backblaze B2,
 * Cloudflare R2, Ceph…). Requests are signed with AWS Signature Version 4 using Node's own
 * crypto, so no SDK is needed.
 */

export type S3Options = {
  /** Empty for Amazon S3; otherwise e.g. https://minio.corp.local:9000 */
  endpoint: string;
  region: string;
  bucket: string;
  /** A folder inside the bucket, "" or ending in "/". */
  prefix: string;
  pathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
};

const EMPTY_HASH = createHash("sha256").update("").digest("hex");
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, data: string) =>
  createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding as SigV4 wants it (encodeURIComponent leaves !'()* alone). */
export function uriEncode(text: string, keepSlash = false): string {
  const encoded = encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return keepSlash ? encoded.replace(/%2F/g, "/") : encoded;
}

/**
 * The Authorization header for a request (SigV4). `headers` must hold every header to sign,
 * host included, with x-amz-date and x-amz-content-sha256 set. Exported for the tests.
 */
export function signV4(input: {
  method: string;
  /** The path as sent, already encoded. */
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service?: string;
}): string {
  const service = input.service ?? "s3";
  const amzDate = input.headers["x-amz-date"];
  const day = amzDate.slice(0, 8);
  const names = Object.keys(input.headers)
    .map((name) => name.toLowerCase())
    .sort();
  const lower = Object.fromEntries(
    Object.entries(input.headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const canonicalHeaders = names
    .map((name) => `${name}:${lower[name].trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const signedHeaders = names.join(";");
  const canonicalQuery = Object.keys(input.query)
    .sort()
    .map((key) => `${uriEncode(key)}=${uriEncode(input.query[key])}`)
    .join("&");
  const canonicalRequest = [
    input.method,
    input.path,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");
  const scope = `${day}/${input.region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), service),
    "aws4_request",
  );
  const signature = createHmac("sha256", key).update(stringToSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`;
}

const xmlText = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");
const tag = (xml: string, name: string) =>
  xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1];

export class S3Backend implements Backend {
  private readonly options: S3Options;
  private readonly base: URL;

  constructor(options: S3Options) {
    this.options = { ...options, prefix: checkPrefix(options.prefix) };
    const endpoint =
      options.endpoint.trim().replace(/\/+$/, "") || `https://s3.${options.region}.amazonaws.com`;
    const url = new URL(endpoint);
    // Amazon: the bucket goes in the hostname, unless path style is chosen. Others: path style.
    if (!options.pathStyle && !options.endpoint.trim())
      url.hostname = `${options.bucket}.${url.hostname}`;
    this.base = url;
  }

  private pathOf(key: string | null): string {
    const object = key === null ? "" : uriEncode(this.options.prefix + key, true);
    const bucketPart = this.base.hostname.startsWith(`${this.options.bucket}.`)
      ? ""
      : `/${uriEncode(this.options.bucket)}`;
    return `${this.base.pathname.replace(/\/+$/, "")}${bucketPart}/${object}`;
  }

  private async request(
    method: string,
    key: string | null,
    query: Record<string, string> = {},
    body?: Buffer,
  ): Promise<Response> {
    const path = this.pathOf(key);
    const payloadHash = body ? sha256(body) : EMPTY_HASH;
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const headers: Record<string, string> = {
      host: this.base.host,
      "x-amz-date": amzDate,
      "x-amz-content-sha256": payloadHash,
    };
    if (body) headers["content-type"] = "application/octet-stream";
    headers.authorization = signV4({
      method,
      path,
      query,
      headers,
      payloadHash,
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      region: this.options.region,
    });
    const search = Object.keys(query).length
      ? `?${Object.keys(query)
          .sort()
          .map((name) => `${uriEncode(name)}=${uriEncode(query[name])}`)
          .join("&")}`
      : "";
    const { host: _host, ...sent } = headers;
    try {
      return await fetch(`${this.base.protocol}//${this.base.host}${path}${search}`, {
        method,
        headers: sent,
        body: body ? new Uint8Array(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      const cause = (err as { cause?: { code?: string; message?: string } }).cause;
      const detail =
        cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
      if (/ENOTFOUND|EAI_AGAIN/.test(detail))
        throw new Error(`The storage address ${this.base.host} could not be found (DNS).`, {
          cause: err,
        });
      if (/ECONNREFUSED/.test(detail))
        throw new Error(`Nothing answered at ${this.base.host}.`, { cause: err });
      if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(detail)) {
        throw new Error(
          `The storage's HTTPS certificate is not trusted (${detail}). For a company CA, start PortBee with NODE_EXTRA_CA_CERTS pointing at the CA certificate.`,
          { cause: err },
        );
      }
      throw new Error(`Could not reach the storage: ${detail}`, { cause: err });
    }
  }

  private async fail(res: Response, what: string): Promise<never> {
    const text = await res.text().catch(() => "");
    const code = tag(text, "Code");
    const message = tag(text, "Message");
    const hints: Record<string, string> = {
      SignatureDoesNotMatch: "The secret access key is wrong (or the region).",
      InvalidAccessKeyId: "The access key ID is not known to the storage.",
      AccessDenied:
        "The key may not do this. It needs to read, write, list and delete in the bucket.",
      NoSuchBucket: `There is no bucket called ${this.options.bucket}.`,
      AuthorizationHeaderMalformed: "The region is wrong for this bucket.",
      PermanentRedirect: "The bucket is in another region: set that region.",
    };
    // The hint explains the usual cause; AWS's own message (it names the region it expects) is kept too.
    const hint = (code && hints[code]) || "";
    const aws = message ? xmlText(message) : "";
    const detail = hint && aws && aws !== hint ? `${hint} AWS says: ${aws}` : hint || aws;
    throw new Error(`${what} failed (${res.status}${code ? ` ${code}` : ""}). ${detail}`.trim());
  }

  async put(key: string, data: Buffer): Promise<void> {
    const res = await this.request("PUT", checkKey(key), {}, data);
    if (!res.ok) await this.fail(res, "Writing");
    await res.arrayBuffer().catch(() => undefined);
  }

  async get(key: string): Promise<Buffer | null> {
    const res = await this.request("GET", checkKey(key));
    if (res.status === 404) {
      await res.arrayBuffer().catch(() => undefined);
      return null;
    }
    if (!res.ok) await this.fail(res, "Reading");
    return Buffer.from(await res.arrayBuffer());
  }

  async list(prefix: string): Promise<string[]> {
    const want = this.options.prefix + checkPrefix(prefix);
    const out: string[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { "list-type": "2", prefix: want };
      if (token) query["continuation-token"] = token;
      const res = await this.request("GET", null, query);
      if (!res.ok) await this.fail(res, "Listing");
      const xml = await res.text();
      for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = xmlText(tag(match[1], "Key") ?? "");
        if (key.startsWith(this.options.prefix) && !key.endsWith("/"))
          out.push(key.slice(this.options.prefix.length));
      }
      token =
        tag(xml, "IsTruncated") === "true"
          ? xmlText(tag(xml, "NextContinuationToken") ?? "") || undefined
          : undefined;
    } while (token);
    return out.sort();
  }

  async remove(key: string): Promise<void> {
    const res = await this.request("DELETE", checkKey(key));
    if (!res.ok && res.status !== 404) await this.fail(res, "Deleting");
    await res.arrayBuffer().catch(() => undefined);
  }

  close() {}
}
