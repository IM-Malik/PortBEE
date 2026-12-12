import { sendDueAlerts } from "./alerts.server.ts";
import { currentLimits } from "../license/store.server.ts";
import { loadRenewals, recheckCert, withinRenewalLimit } from "./store.server.ts";

/**
 * Once an hour: re-reads certificates that have a site (at most once a day each), then sends
 * Teams/Slack alerts. Alerts wait until 08:00 server time, so nobody is pinged at night.
 */
const HOUR = 3_600_000;
const SEND_FROM_HOUR = 8;
let busy = false;

export function ensureRenewalChecker() {
  const shared = globalThis as { __portbeeRenewals?: boolean };
  if (shared.__portbeeRenewals) return;
  shared.__portbeeRenewals = true;
  console.log("[renewals] daily checks started");
  setInterval(() => void tick(), HOUR).unref?.();
  setTimeout(() => void tick(), 30_000).unref?.();
}

export async function tick(now = new Date()) {
  if (busy) return;
  busy = true;
  try {
    const limits = await currentLimits(now);
    // Items over the license limit are not checked.
    const { certs } = withinRenewalLimit(await loadRenewals(), limits.renewals);
    for (const cert of certs) {
      if (!cert.site) continue;
      const last = cert.lastCheck ? Date.parse(cert.lastCheck.at) : 0;
      if (now.getTime() - last < 23 * HOUR) continue;
      try {
        const { changed, item } = await recheckCert(cert.id, limits);
        if (changed) {
          const { audit } = await import("../audit/log.server.ts");
          await audit(
            "renewals.cert.renewed",
            `${item.name}: the site now shows a certificate ending ${item.expires}`,
            { user: null },
          );
        }
      } catch (err) {
        console.error(
          `[renewals] check of ${cert.site.host}:${cert.site.port} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    if (now.getHours() >= SEND_FROM_HOUR) {
      const sent = await sendDueAlerts(now);
      if (sent) console.log(`[renewals] sent an alert about ${sent} item(s)`);
    }
  } catch (err) {
    console.error("[renewals] check failed:", err);
  } finally {
    busy = false;
  }
}
