import { createHmac } from "node:crypto";
import { checkKey, checkPrefix, type Backend } from "./backend.server.ts";

/**
 * Storage in an Azure Blob Storage container, signed with the storage account key ("Shared Key")
 * or with a SAS token. Talks to the Blob REST API directly, so no SDK is needed.
 */

export type AzureOptions = {
  account: string;
  container: string;
  /** A folder inside the container, "" or ending in "/". */
  prefix: string;
  /** Empty: https://<account>.blob.core.windows.net. Otherwise e.g. Azurite's http://127.0.0.1:10000/<account>. */
  endpoint: string;
  /** The account key (base64), for Shared Key. */
  accountKey: string | null;
  /** A SAS token ("sv=…&sig=…"), used instead of the key. */
  sasToken: string | null;
};

const VERSION = "2021-08-06";
const encodePath = (text: string) =>
  encodeURIComponent(text)
    .replace(/%2F/g, "/")
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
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

/**
 * The Shared Key signature for a Blob request (exported for the tests). `path` is the URL path as
 * sent, `query` the query parameters, `headers` the request headers (lower-case names).
 */
export function sharedKey(input: {
  method: string;
  account: string;
  key: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
}): string {
  const h = input.headers;
  const length = h["content-length"] && h["content-length"] !== "0" ? h["content-length"] : "";
  const msHeaders = Object.keys(h)
    .filter((name) => name.startsWith("x-ms-"))
    .sort()
    .map((name) => `${name}:${h[name].trim()}\n`)
    .join("");
  const params = Object.keys(input.query)
    .map((name) => name.toLowerCase())
    .sort()
    .map(
      (name) =>
        `\n${name}:${input.query[Object.keys(input.query).find((key) => key.toLowerCase() === name)!]}`,
    )
    .join("");
  const resource = `/${input.account}${input.path}${params}`;
  const toSign = [
    input.method,
    h["content-encoding"] ?? "",
    h["content-language"] ?? "",
    length,
    h["content-md5"] ?? "",
    h["content-type"] ?? "",
    "", // Date: x-ms-date is used instead
    h["if-modified-since"] ?? "",
    h["if-match"] ?? "",
    h["if-none-match"] ?? "",
    h["if-unmodified-since"] ?? "",
    h.range ?? "",
  ].join("\n");
  const signature = createHmac("sha256", Buffer.from(input.key, "base64"))
    .update(`${toSign}\n${msHeaders}${resource}`, "utf8")
    .digest("base64");
  return `SharedKey ${input.account}:${signature}`;
}

export class AzureBackend implements Backend {
  private readonly options: AzureOptions;
  private readonly base: URL;

  constructor(options: AzureOptions) {
    this.options = {
      ...options,
      prefix: checkPrefix(options.prefix),
      sasToken: options.sasToken?.trim().replace(/^\?/, "") || null,
    };
    if (!this.options.accountKey && !this.options.sasToken)
      throw new Error("Enter the account key or a SAS token.");
    this.base = new URL(
      options.endpoint.trim().replace(/\/+$/, "") ||
        `https://${options.account}.blob.core.windows.net`,
    );
  }

  private async request(
    method: string,
    blob: string | null,
    query: Record<string, string> = {},
    body?: Buffer,
  ): Promise<Response> {
    const path = `${this.base.pathname.replace(/\/+$/, "")}/${encodePath(this.options.container)}${blob === null ? "" : `/${encodePath(this.options.prefix + blob)}`}`;
    const headers: Record<string, string> = {
      "x-ms-date": new Date().toUTCString(),
      "x-ms-version": VERSION,
    };
    if (body) {
      headers["x-ms-blob-type"] = "BlockBlob";
      headers["content-type"] = "application/octet-stream";
      headers["content-length"] = String(body.length);
    }
    let search = Object.keys(query)
      .map((name) => `${encodeURIComponent(name)}=${encodeURIComponent(query[name])}`)
      .join("&");
    if (this.options.sasToken)
      search = search ? `${search}&${this.options.sasToken}` : this.options.sasToken;
    else
      headers.authorization = sharedKey({
        method,
        account: this.options.account,
        key: this.options.accountKey!,
        path,
        query,
        headers,
      });
    const { "content-length": _length, ...sent } = headers;
    try {
      return await fetch(
        `${this.base.protocol}//${this.base.host}${path}${search ? `?${search}` : ""}`,
        {
          method,
          headers: sent,
          body: body ? new Uint8Array(body) : undefined,
          signal: AbortSignal.timeout(30_000),
        },
      );
    } catch (err) {
      const cause = (err as { cause?: { code?: string; message?: string } }).cause;
      const detail =
        cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
      if (/ENOTFOUND|EAI_AGAIN/.test(detail))
        throw new Error(
          `The storage account address ${this.base.host} could not be found: check the account name.`,
          { cause: err },
        );
      throw new Error(`Could not reach Azure Storage: ${detail}`, { cause: err });
    }
  }

  private async fail(res: Response, what: string): Promise<never> {
    const text = await res.text().catch(() => "");
    const code = tag(text, "Code") ?? res.headers.get("x-ms-error-code") ?? undefined;
    const hints: Record<string, string> = {
      AuthenticationFailed: "The account key or SAS token is wrong, or the SAS token has expired.",
      AuthorizationPermissionMismatch:
        "The SAS token may not do this: it needs read, write, list and delete.",
      AuthorizationFailure:
        "The key or SAS token was refused, or the storage account's network rules block this server.",
      ContainerNotFound: `There is no container called ${this.options.container}.`,
    };
    throw new Error(
      `${what} failed (${res.status}${code ? ` ${code}` : ""}). ${(code && hints[code]) || xmlText(tag(text, "Message") ?? "").split("\n")[0]}`.trim(),
    );
  }

  async put(key: string, data: Buffer): Promise<void> {
    const res = await this.request("PUT", checkKey(key), {}, data);
    if (!res.ok) await this.fail(res, "Writing");
    await res.arrayBuffer().catch(() => undefined);
  }

  async get(key: string): Promise<Buffer | null> {
    const res = await this.request("GET", checkKey(key));
    if (
      res.status === 404 &&
      (res.headers.get("x-ms-error-code") ?? "BlobNotFound") === "BlobNotFound"
    ) {
      await res.arrayBuffer().catch(() => undefined);
      return null;
    }
    if (!res.ok) await this.fail(res, "Reading");
    return Buffer.from(await res.arrayBuffer());
  }

  async list(prefix: string): Promise<string[]> {
    const want = this.options.prefix + checkPrefix(prefix);
    const out: string[] = [];
    let marker: string | undefined;
    do {
      const query: Record<string, string> = { comp: "list", prefix: want, restype: "container" };
      if (marker) query.marker = marker;
      const res = await this.request("GET", null, query);
      if (!res.ok) await this.fail(res, "Listing");
      const xml = await res.text();
      for (const match of xml.matchAll(/<Blob>([\s\S]*?)<\/Blob>/g)) {
        const name = xmlText(tag(match[1], "Name") ?? "");
        if (name.startsWith(this.options.prefix)) out.push(name.slice(this.options.prefix.length));
      }
      marker = xmlText(tag(xml, "NextMarker") ?? "") || undefined;
    } while (marker);
    return out.sort();
  }

  async remove(key: string): Promise<void> {
    const res = await this.request("DELETE", checkKey(key));
    if (!res.ok && res.status !== 404) await this.fail(res, "Deleting");
    await res.arrayBuffer().catch(() => undefined);
  }

  close() {}
}
