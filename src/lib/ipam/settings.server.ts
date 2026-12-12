import path from "node:path";
import { cleanMethods, DEFAULT_METHODS, type ScanMethods } from "../scan/methods.ts";
import type { IpamNet } from "./types.ts";
import { cleanCriticalCheck, type CriticalCheck } from "./critical.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

/**
 * IPAM's own settings (Advanced settings): the default scan methods, and how critical devices
 * are checked.
 */
const file = () => path.join(process.cwd(), "data", "ipam-settings.json");

type Saved = { methods?: unknown; critical?: unknown };

const readSaved = () => readJsonFile<Saved | null>(file(), () => null);

/** Changes one part of the settings file and keeps the rest. */
function updateSaved(change: (saved: Saved) => Saved): Promise<void> {
  return withFileLock(file(), async () => {
    const saved = (await readSaved()) ?? {};
    await writeJsonFile(file(), change(saved), { mode: 0o644 });
  });
}

export async function loadDefaultMethods(): Promise<ScanMethods> {
  const parsed = await readSaved();
  return parsed ? cleanMethods(parsed.methods) : { ...DEFAULT_METHODS };
}

export async function saveDefaultMethods(methods: ScanMethods): Promise<ScanMethods> {
  const clean = cleanMethods(methods);
  await updateSaved((saved) => ({ ...saved, methods: clean }));
  return clean;
}

/** How every critical device is checked. */
export async function loadCriticalCheck(): Promise<CriticalCheck> {
  return cleanCriticalCheck((await readSaved())?.critical);
}

export async function saveCriticalCheck(check: CriticalCheck): Promise<CriticalCheck> {
  const clean = cleanCriticalCheck(check);
  await updateSaved((saved) => ({ ...saved, critical: clean }));
  return clean;
}

/**
 * How a network is scanned: its own methods, or the IPAM default. Without Advanced settings in
 * the license (Community, or an ended license), every scan is ping only, as before; saved
 * choices are kept and come back with a license.
 */
export async function methodsFor(
  net: Pick<IpamNet, "methods">,
  licensed: boolean,
): Promise<ScanMethods> {
  if (!licensed) return { ...DEFAULT_METHODS };
  return net.methods ? cleanMethods(net.methods) : loadDefaultMethods();
}
