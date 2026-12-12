import { diffLines } from "diff";
import {
  allCopies,
  deleteCopy,
  readCopy,
  readCopyMeta,
  readStatus,
  safeIp,
} from "./copies.server.ts";
import { listBackupDevices } from "./devices.server.ts";
import { NOISE, normalizeLine } from "./run.server.ts";
import { sectionsOf } from "./sections.ts";
import { isConfigCommand } from "../vendors/catalog.ts";
import type { DiffLine, SwitchStatus, VersionInfo } from "./types.ts";

/** Every switch in the shared list, with what is known about its backups. */
export async function overview(): Promise<SwitchStatus[]> {
  const rows: SwitchStatus[] = [];
  const copies = await allCopies();
  for (const target of await listBackupDevices()) {
    const ids = copies.get(safeIp(target.ip)) ?? [];
    const status = await readStatus(target.ip);
    const newest = ids.at(-1) ? await meta(target.ip, ids.at(-1)!) : null;
    rows.push({
      ip: target.ip,
      name: target.name || target.ip,
      vendor: target.vendor,
      versions: ids.length,
      lastSaved: newest?.at ?? null,
      lastChecked: status?.at ?? null,
      lastOk: status?.ok ?? null,
      lastError: status?.error ?? null,
    });
  }
  return rows;
}

async function meta(ip: string, id: string): Promise<VersionInfo | null> {
  const info = await readCopyMeta(ip, id);
  if (!info) return null;
  return {
    id,
    at: info.at,
    refreshedAt: info.refreshedAt ?? null,
    changed: info.changed ?? null,
    by: info.by ?? null,
    how: info.how,
    commands: info.commands ?? [],
    bytes: info.bytes ?? 0,
    vendor: info.vendor ?? "cisco",
  };
}

/** Newest first. */
export async function versions(ip: string): Promise<VersionInfo[]> {
  const out: VersionInfo[] = [];
  for (const id of ((await allCopies()).get(safeIp(ip)) ?? []).reverse()) {
    const info = await meta(ip, id);
    if (info) out.push(info);
  }
  return out;
}

export async function readVersion(ip: string, id: string): Promise<string> {
  const text = await readCopy(ip, id);
  if (text === null) throw new Error("That backup no longer exists.");
  return text;
}

/** Line-by-line changes from `olderId` to `newerId`, without the header lines. */
export async function compare(ip: string, olderId: string, newerId: string): Promise<DiffLine[]> {
  // Compare the config (sh run / startup) when the copies have it: clock, logs and counters change
  // every time and would hide the real changes. Without a config section, compare everything.
  const pick = (text: string) => {
    const sections = sectionsOf(text);
    const config = sections.filter((section) => isConfigCommand(section.command));
    if (!config.length)
      return text.replace(/^(! (?:PortBee|Portcurse) config backup.*\n! Taken.*\n!\n)/, "");
    return (
      config
        .map(
          (section) =>
            (config.length > 1 ? `! ===== ${section.command} =====\n` : "") + section.output,
        )
        .join("\n") + "\n"
    );
  };
  // Secrets that some devices re-encrypt every time (FortiOS "ENC …") would show as changed.
  const stable = (text: string) => text.split("\n").map(normalizeLine).join("\n");
  const older = stable(pick(await readVersion(ip, olderId)));
  const newer = stable(pick(await readVersion(ip, newerId)));
  const out: DiffLine[] = [];
  for (const part of diffLines(older, newer)) {
    const kind = part.added ? "add" : part.removed ? "del" : "same";
    const lines = part.value.replace(/\n$/, "").split("\n");
    for (const text of lines) {
      // Timestamps and counters that change on every save are not real changes.
      if (kind !== "same" && NOISE.some((re) => re.test(text.trim()))) {
        if (kind === "add") out.push({ kind: "same", text });
        continue;
      }
      out.push({ kind, text });
    }
  }
  return out;
}

export async function deleteVersion(ip: string, id: string): Promise<void> {
  await deleteCopy(ip, id);
}
