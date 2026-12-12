import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import {
  BANNER_DAY_CHOICES,
  DEFAULT_BANNER,
  daysLeft,
  levelFor,
  moreUrgent,
  webhookKind,
  type BannerSettings,
  type Level,
} from "./logic.ts";
import { FEATURES } from "../edition.ts";
import { currentLimits, hasFeature } from "../license/store.server.ts";
import { activeRenewalIds, loadRenewals, withinRenewalLimit } from "./store.server.ts";
import type { AlertInfo } from "./types.ts";

/**
 * Teams / Slack alerts (Pro and Enterprise). Each certificate or license is announced once when it reaches 90, 30 and
 * 7 days, and once when it expires. Renewing it (a new end date) starts over.
 */
type Stored = {
  /** The webhook address, encrypted: it works as a password for posting to the channel. */
  webhook: string | null;
  notified: Record<string, { expires: string; level: Level }>;
  lastSent: string | null;
  lastError: string | null;
  /** The banner everyone sees on the website. Missing: on, 30 days. */
  banner?: BannerSettings;
};

const file = () => path.join(process.cwd(), "data", "renewal-alerts.json");

async function read(): Promise<Stored> {
  try {
    const parsed = JSON.parse(await readFile(file(), "utf8")) as Partial<Stored>;
    return {
      webhook: parsed.webhook ?? null,
      notified: parsed.notified ?? {},
      lastSent: parsed.lastSent ?? null,
      lastError: parsed.lastError ?? null,
      banner: parsed.banner,
    };
  } catch {
    return { webhook: null, notified: {}, lastSent: null, lastError: null };
  }
}

async function write(next: Stored) {
  await mkdir(path.dirname(file()), { recursive: true });
  const temp = `${file()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  await rename(temp, file());
}

function webhookOf(stored: Stored): string | null {
  if (!stored.webhook) return null;
  try {
    return open(stored.webhook);
  } catch {
    return null;
  }
}

export async function alertInfo(): Promise<AlertInfo> {
  const stored = await read();
  const url = webhookOf(stored);
  let host: string | null;
  try {
    host = url ? new URL(url).hostname : null;
  } catch {
    host = null;
  }
  return {
    configured: url !== null,
    kind: url ? webhookKind(url) : null,
    host,
    lastSent: stored.lastSent,
    lastError: stored.lastError,
    on: await hasFeature(FEATURES.alerts),
    banner: await bannerSettings(),
  };
}

let localForTests = false;
/** For tests only: let a stand-in on this machine (http://127.0.0.1) receive webhooks. */
export function allowLocalWebhooksForTests(on: boolean) {
  localForTests = on;
}

export function checkWebhookUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error("Paste the whole webhook address, starting with https://.");
  }
  if (localForTests && parsed.hostname === "127.0.0.1") return parsed.toString();
  if (parsed.protocol !== "https:")
    throw new Error("The webhook address must start with https://.");
  // Not this server itself, and not link-local addresses such as a cloud's metadata service
  // (169.254.169.254): Test sends a POST there (audit S-30). Company addresses (10.x, 192.168.x…)
  // are fine, for a relay on the internal network.
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127\./.test(host) ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^169\.254\./.test(host) ||
    /^fe80:/.test(host)
  ) {
    throw new Error(
      "The webhook address can't be this server or a link-local address. Use the chat service's own address.",
    );
  }
  return parsed.toString();
}

export async function setWebhook(url: string | null): Promise<AlertInfo> {
  const stored = await read();
  stored.webhook = url ? seal(checkWebhookUrl(url)) : null;
  stored.lastError = null;
  await write(stored);
  return alertInfo();
}

export type AlertLine = {
  level: Level;
  kind: "Certificate" | "License";
  name: string;
  appliesTo: string;
  expires: string;
  days: number;
  company: string;
};

const LEVEL_WORD: Record<Level, string> = {
  expired: "EXPIRED",
  week: "7 days",
  month: "30 days",
  quarter: "90 days",
  ok: "",
};

function lineText(line: AlertLine, bold: (text: string) => string): string {
  const when =
    line.days < 0
      ? `ended ${line.expires}`
      : line.days === 0
        ? `ends today (${line.expires})`
        : `ends ${line.expires}, ${line.days} days left`;
  const what = line.appliesTo ? `${line.name} (${line.appliesTo})` : line.name;
  return `${bold(LEVEL_WORD[line.level])} · ${line.kind}: ${what} — ${when}${line.company ? ` · renew with ${line.company}` : ""}`;
}

/** The body for each kind of webhook. Teams workflows take an Adaptive Card; Slack takes text. */
export function webhookBody(
  kind: "teams" | "slack" | "other",
  title: string,
  lines: AlertLine[],
  footer: string,
): unknown {
  if (kind === "slack") {
    return {
      text: [
        `*${title}*`,
        ...lines.map((line) => `• ${lineText(line, (t) => `*${t}*`)}`),
        footer ? `_${footer}_` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  if (kind === "teams") {
    return {
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.4",
            body: [
              { type: "TextBlock", text: title, weight: "Bolder", size: "Medium", wrap: true },
              ...lines.map((line) => ({
                type: "TextBlock",
                text: `- ${lineText(line, (t) => `**${t}**`)}`,
                wrap: true,
                spacing: "Small",
                color:
                  line.level === "expired" || line.level === "week"
                    ? "Attention"
                    : line.level === "month"
                      ? "Warning"
                      : "Default",
              })),
              ...(footer
                ? [{ type: "TextBlock", text: footer, isSubtle: true, size: "Small", wrap: true }]
                : []),
            ],
          },
        },
      ],
    };
  }
  return {
    title,
    text: [title, ...lines.map((line) => `- ${lineText(line, (t) => t)}`), footer]
      .filter(Boolean)
      .join("\n"),
    items: lines,
  };
}

async function post(url: string, body: unknown): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    throw new Error(
      cause === "ENOTFOUND" || cause === "EAI_AGAIN"
        ? "Could not find the webhook's server. This server may have no internet access."
        : `Could not reach the webhook: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(
      `The webhook answered ${response.status}${text ? `: ${text}` : ""}. Check the address in Teams or Slack.`,
    );
  }
}

export async function sendTest(): Promise<AlertInfo> {
  const stored = await read();
  const url = webhookOf(stored);
  if (!url) throw new Error("Save a webhook address first.");
  const example: AlertLine = {
    level: "month",
    kind: "Certificate",
    name: "Test message",
    appliesTo: "PortBee",
    expires: "—",
    days: 30,
    company: "",
  };
  try {
    await post(
      url,
      webhookBody(
        webhookKind(url),
        "PortBee test: alerts for Certs & Licenses will look like this",
        [example],
        "Nothing has expired. This is only a test.",
      ),
    );
    stored.lastError = null;
  } catch (err) {
    stored.lastError = err instanceof Error ? err.message : String(err);
    await write(stored);
    throw err;
  }
  await write(stored);
  return alertInfo();
}

/** What is due for an alert now, without sending. Exported for tests. */
export function dueAlerts(
  data: Awaited<ReturnType<typeof loadRenewals>>,
  notified: Stored["notified"],
  now: Date,
): { lines: AlertLine[]; next: Stored["notified"] } {
  const companyName = (id: string | null) =>
    data.companies.find((item) => item.id === id)?.name ?? "";
  const items = [
    ...data.certs.map((item) => ({
      id: item.id,
      kind: "Certificate" as const,
      name: item.name,
      appliesTo: item.appliesTo,
      expires: item.expires,
      companyId: item.companyId,
    })),
    ...data.licenses.map((item) => ({
      id: item.id,
      kind: "License" as const,
      name: item.name,
      appliesTo: item.appliesTo,
      expires: item.expires,
      companyId: item.companyId,
    })),
  ];
  const next: Stored["notified"] = {};
  const lines: AlertLine[] = [];
  for (const item of items) {
    const days = daysLeft(item.expires, now);
    const level = levelFor(days);
    const before = notified[item.id];
    // A new end date (renewed) starts over.
    const was: Level = before && before.expires === item.expires ? before.level : "ok";
    if (level !== "ok" && moreUrgent(level, was)) {
      lines.push({
        level,
        kind: item.kind,
        name: item.name,
        appliesTo: item.appliesTo,
        expires: item.expires,
        days,
        company: companyName(item.companyId),
      });
      next[item.id] = { expires: item.expires, level };
    } else if (was !== "ok") {
      next[item.id] = { expires: item.expires, level: was };
    }
  }
  lines.sort((a, b) => a.days - b.days);
  return { lines, next };
}

/** Sends one message listing everything that reached a new step. Returns how many lines went out. */
export async function sendDueAlerts(now = new Date()): Promise<number> {
  const stored = await read();
  const url = webhookOf(stored);
  if (!url) return 0;
  // Without a license that includes alerts nothing is sent. The address and the steps already
  // announced are kept, so alerts carry on where they left off once a license is added.
  if (!(await hasFeature(FEATURES.alerts, now))) return 0;
  // Items over the license limit get no alerts. Their earlier alert steps are kept, so unlocking
  // one later does not repeat alerts already sent.
  const data = await loadRenewals();
  const limit = (await currentLimits(now)).renewals;
  const active = activeRenewalIds(data, limit);
  const { lines, next } = dueAlerts(withinRenewalLimit(data, limit), stored.notified, now);
  const saved = new Set([...data.certs, ...data.licenses].map((item) => item.id));
  for (const [id, step] of Object.entries(stored.notified)) {
    if (!active.has(id) && saved.has(id)) next[id] = step;
  }
  if (!lines.length) {
    stored.notified = next;
    await write(stored);
    return 0;
  }
  const title =
    lines.length === 1
      ? "PortBee: 1 renewal needs attention"
      : `PortBee: ${lines.length} renewals need attention`;
  try {
    await post(
      url,
      webhookBody(
        webhookKind(url),
        title,
        lines,
        "From Certs & Licenses. Each item is announced at 90, 30 and 7 days, and when it expires.",
      ),
    );
  } catch (err) {
    stored.lastError = err instanceof Error ? err.message : String(err);
    await write(stored);
    return 0;
  }
  stored.notified = next;
  stored.lastSent = now.toISOString();
  stored.lastError = null;
  await write(stored);
  return lines.length;
}

/** The website banner's settings (on, 30 days, unless changed). */
export async function bannerSettings(): Promise<BannerSettings> {
  const saved = (await read()).banner;
  return {
    on: saved?.on ?? DEFAULT_BANNER.on,
    days: (BANNER_DAY_CHOICES as readonly number[]).includes(saved?.days ?? -1)
      ? saved!.days
      : DEFAULT_BANNER.days,
  };
}

export async function setBannerSettings(next: BannerSettings): Promise<BannerSettings> {
  if (!(BANNER_DAY_CHOICES as readonly number[]).includes(next.days))
    throw new Error("Choose 7, 14, 30, 60 or 90 days.");
  const stored = await read();
  await write({ ...stored, banner: { on: next.on, days: next.days } });
  return bannerSettings();
}

/** One line of a chat alert from elsewhere in PortBee (IPAM's critical devices). */
export type ChatLine = { text: string; tone: "bad" | "good" | "plain" };

/**
 * A message body for each kind of webhook, for alerts that are not about renewals. `*bold*` in a
 * line is bold in Slack and Teams alike. Exported for tests.
 */
export function chatBody(
  kind: "teams" | "slack" | "other",
  title: string,
  lines: ChatLine[],
  footer: string,
): unknown {
  if (kind === "slack") {
    return {
      text: [`*${title}*`, ...lines.map((line) => `• ${line.text}`), footer ? `_${footer}_` : ""]
        .filter(Boolean)
        .join("\n"),
    };
  }
  const plain = (text: string) => text.replace(/\*([^*]+)\*/g, "$1");
  if (kind === "teams") {
    return {
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.4",
            body: [
              { type: "TextBlock", text: title, weight: "Bolder", size: "Medium", wrap: true },
              ...lines.map((line) => ({
                type: "TextBlock",
                text: `- ${line.text.replace(/\*([^*]+)\*/g, "**$1**")}`,
                wrap: true,
                spacing: "Small",
                color:
                  line.tone === "bad" ? "Attention" : line.tone === "good" ? "Good" : "Default",
              })),
              ...(footer
                ? [{ type: "TextBlock", text: footer, isSubtle: true, size: "Small", wrap: true }]
                : []),
            ],
          },
        },
      ],
    };
  }
  return {
    title,
    text: [title, ...lines.map((line) => `- ${plain(line.text)}`), footer]
      .filter(Boolean)
      .join("\n"),
  };
}

/**
 * Sends one message to the Teams or Slack webhook saved in Certs & Licenses → Alerts. Returns
 * false, without throwing, when nothing was sent: no webhook, a license without alerts, or the
 * webhook failed (the error is kept and shown on the Alerts tab).
 */
export async function sendChatAlert(
  title: string,
  lines: ChatLine[],
  footer: string,
  now = new Date(),
): Promise<boolean> {
  const url = webhookOf(await read());
  if (!url || !lines.length) return false;
  if (!(await hasFeature(FEATURES.alerts, now))) return false;
  let error: string | null = null;
  try {
    await post(url, chatBody(webhookKind(url), title, lines, footer));
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  // Read again: the renewal checks may have written in the meantime.
  const stored = await read();
  stored.lastError = error;
  if (!error) stored.lastSent = now.toISOString();
  await write(stored);
  return !error;
}
