import { compareVersions } from "../../../scripts/release/changelog.mjs";

/**
 * Which updates to offer, and whether a license covers a version. Shared by the server and the
 * Updates page.
 *
 * - Feature releases and the newest version's security fixes are for everyone ("all").
 * - A fix for an older line (1.3.4 while 1.5 is out) is for licensed customers ("licensed"), so
 *   paying customers can stay on a version they trust and still get its fixes.
 * - The maintenance window: a paid key covers the versions released before its end date. A newer
 *   version runs with the Community limits until the key is renewed (or PortBee goes back).
 */

export type Release = {
  version: string;
  /** YYYY-MM-DD. */
  released: string;
  line: "all" | "licensed";
  notes: string;
  file: string;
  url: string;
  sha256: string | null;
};

export type Offer = Release & {
  /** "newest": the newest release for everyone; "line": a fix for the version line running now. */
  kind: "newest" | "line";
  /** Whether the license here covers it (always true without a paid license: nothing to lose). */
  covered: boolean;
};

/** "1.3" from "1.3.4". */
const lineOf = (version: string) => version.split(".").slice(0, 2).join(".");

/** Whether a key that ends on `expires` covers a version released on `released` (both YYYY-MM-DD). */
export function covers(expires: string, released: string): boolean {
  return released <= expires;
}

/**
 * The updates to offer this installation: the newest release for everyone, and, with a valid paid
 * license, the newest fix on the version line running now when that is not the newest line.
 */
export function offersFor(
  current: string,
  releases: Release[],
  license: { expires: string } | null,
): Offer[] {
  const newer = releases
    .filter((release) => compareVersions(release.version, current) > 0)
    .sort((a, b) => compareVersions(b.version, a.version));
  const covered = (release: Release) =>
    license ? covers(license.expires, release.released) : true;
  const out: Offer[] = [];
  const newest = newer.find((release) => release.line === "all");
  if (newest) out.push({ ...newest, kind: "newest", covered: covered(newest) });
  if (license) {
    const fix = newer.find(
      (release) =>
        lineOf(release.version) === lineOf(current) && release.version !== newest?.version,
    );
    if (fix) out.push({ ...fix, kind: "line", covered: covered(fix) });
  }
  return out;
}

/** Reads releases.json (from the releases page, or an uploaded copy); ignores anything malformed. */
export function readReleases(json: unknown): Release[] {
  const list = (json as { releases?: unknown })?.releases;
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .filter(
      (item) =>
        typeof item.version === "string" &&
        /^\d+\.\d+\.\d+$/.test(item.version) &&
        typeof item.released === "string" &&
        typeof item.url === "string",
    )
    .map((item) => ({
      version: item.version as string,
      released: item.released as string,
      line: item.line === "licensed" ? ("licensed" as const) : ("all" as const),
      notes: typeof item.notes === "string" ? item.notes.slice(0, 20_000) : "",
      file: typeof item.file === "string" ? item.file : `portbee-${item.version as string}.tar.gz`,
      url: item.url as string,
      sha256:
        typeof item.sha256 === "string" && /^[0-9a-f]{64}$/.test(item.sha256) ? item.sha256 : null,
    }));
}
