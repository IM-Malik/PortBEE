import { allows, type Permissions } from "../users/permissions.ts";

/**
 * Who may run a button, and what someone who may not sees of it.
 *
 * Two settings decide, and they never disagree:
 *   1. Settings → Roles gives each role a level in Buttons. Only roles at "Use" or above can run
 *      any button at all. This stays the master switch.
 *   2. A button's own list of roles ("Who can run this", Pro and Enterprise) can only narrow that
 *      down. It never lets a role run anything Settings → Roles does not.
 * An empty list means everyone Settings → Roles allows. Owner and Admin can always run every button,
 * so nobody gets locked out. Buttons made for a Config Backups job follow Config Backups instead.
 */

/** Owner and Admin: always run every button, and never need to be picked. */
export const ALWAYS_RUN = ["owner", "admin"] as const;

/** How buttons someone may not run show on the Buttons page (an admin's choice, for everyone). */
export type NoAccessMode = "grey" | "hide";
export const NO_ACCESS_MODES: { id: NoAccessMode; label: string }[] = [
  { id: "grey", label: "Show greyed out" },
  { id: "hide", label: "Hide" },
];

/**
 * A button's list as it is stored: Read-only ("viewer") and custom role ids. Empty: everyone
 * Settings → Roles allows. ["admin"] alone: only Owner and Admin (nothing else ticked, or every
 * role on the list was deleted). Owner and Admin are never listed next to other roles: they always run.
 */
export function cleanRoles(roles: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  let adminOnly = false;
  for (const role of roles ?? []) {
    if (typeof role !== "string" || !role) continue;
    if ((ALWAYS_RUN as readonly string[]).includes(role)) {
      adminOnly = true;
      continue;
    }
    if (!out.includes(role)) out.push(role);
  }
  return out.length ? out : adminOnly ? ["admin"] : [];
}

/** A list with every role in `gone` taken off. A list left empty means Admin only, never everyone. */
export function withoutRoles(
  roles: readonly string[] | null | undefined,
  gone: string[],
): string[] {
  const list = cleanRoles(roles);
  if (!list.length) return [];
  const left = list.filter((id) => !gone.includes(id));
  return left.length ? left : ["admin"];
}

/** True when the button's role list lets this role through (an empty list lets everyone through). */
export function listAllows(role: string, buttonRoles: readonly string[] | null | undefined) {
  if ((ALWAYS_RUN as readonly string[]).includes(role)) return true;
  const list = cleanRoles(buttonRoles);
  return list.length === 0 || list.includes(role);
}

/** True when someone with this role may run the button: both settings must agree. */
export function canRunButton(
  role: string,
  permissions: Permissions,
  buttonRoles: readonly string[] | null | undefined,
): boolean {
  if ((ALWAYS_RUN as readonly string[]).includes(role)) return true;
  return allows(permissions, "buttons", "use") && listAllows(role, buttonRoles);
}

/**
 * What someone sees of a button:
 *   full     everything, as before
 *   limited  only its name and the roles that can run it (greyed out)
 *   hidden   nothing: the button is left out of the page
 * Anyone who manages buttons sees everything, so they can edit it. Someone left out by the button's
 * role list sees it greyed out or not at all, as the admin chose. Someone whose role only views
 * buttons (Settings → Roles) still sees the buttons open to everyone, as before.
 */
export function visibility(
  role: string,
  permissions: Permissions,
  buttonRoles: readonly string[] | null | undefined,
  mode: NoAccessMode,
): "full" | "limited" | "hidden" {
  if (allows(permissions, "buttons", "manage")) return "full";
  if (listAllows(role, buttonRoles)) return "full";
  return mode === "hide" ? "hidden" : "limited";
}

/** "Admin and NetOps": who can run a button, for the card and for refusals. */
export function runnersText(names: readonly string[]): string {
  const all = ["Admin", ...names];
  return all.length === 1 ? all[0] : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}
