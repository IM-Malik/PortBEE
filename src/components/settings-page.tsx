import { Link } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import {
  Archive,
  KeyRound,
  Lock,
  LogIn,
  Palette,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Users,
} from "lucide-react";
import { AppearancePanel } from "@/components/appearance-panel";
import { AuditPanel } from "@/components/audit-panel";
import { HttpsPanel } from "@/components/https-panel";
import { LicensePanel } from "@/components/license-panel";
import { RetentionPanel } from "@/components/retention-panel";
import { GroupRolesPanel } from "@/components/group-roles-panel";
import { RolesPanel } from "@/components/roles-panel";
import { StoragePanel } from "@/components/storage-panel";
import { SignInPanel } from "@/components/signin-panel";
import { SsoPanel } from "@/components/sso-panel";
import { UsersPanel } from "@/components/users-panel";
import type { AppSearch, SettingsSection } from "@/lib/nav/search";
import type { StorageMode } from "@/lib/storage/types";
import { useMe } from "@/lib/users/me";
import { allows, type AreaId, type Level } from "@/lib/users/permissions";
import { cn } from "@/lib/utils";
import { onTabKeys, tabClass, tabRowClass, useOpenTabInView } from "@/components/ui/tabs";
import { UpdatesPanel } from "@/components/updates-panel";
import { PowerPanel } from "@/components/power-panel";

export type { SettingsSection };

/** Each section, and the area and level a role needs to see it (none: everyone). */
const SECTIONS: {
  id: SettingsSection;
  label: string;
  description: string;
  icon: typeof Users;
  needs?: [AreaId, Level];
}[] = [
  {
    id: "users",
    label: "Users",
    description: "Who can sign in to PortBee on this server.",
    icon: Users,
  },
  {
    id: "roles",
    label: "Roles",
    description:
      "What each role may do in each tool and settings area: no access, view, use or admin. Give roles to users, or to directory and SSO groups.",
    icon: ShieldCheck,
    needs: ["users", "view"],
  },
  {
    id: "signin",
    label: "Sign-in",
    description:
      "Let people sign in with their company account: single sign-on or the directory (LDAP).",
    icon: LogIn,
    needs: ["signin", "manage"],
  },
  {
    id: "https",
    label: "HTTPS",
    description:
      "The certificate PortBee serves with: create a self-signed one, request one from a certificate authority, or install one you have.",
    icon: Lock,
    needs: ["https", "view"],
  },
  {
    id: "license",
    label: "License",
    description:
      "Which edition this server runs and its limits, or add a license key to raise them.",
    icon: KeyRound,
  },
  {
    id: "updates",
    label: "Updates",
    description:
      "Which PortBee version runs here: check for a newer one, install it, or go back; restart or stop PortBee.",
    icon: RefreshCw,
    needs: ["updates", "view"],
  },
  {
    id: "audit",
    label: "Audit log",
    description: "Who signed in and who changed what, and when.",
    icon: ScrollText,
    needs: ["audit", "view"],
  },
  {
    id: "retention",
    label: "Data storage",
    description:
      "Where config backups and the audit log are kept (this server, another server or cloud storage), and for how long.",
    icon: Archive,
    needs: ["storage", "view"],
  },
  {
    id: "appearance",
    label: "Theme",
    description:
      "How PortBee looks for you: colours, fonts and lines. Everyone starts on Honey; pick your own.",
    icon: Palette,
  },
];

export function SettingsPage({
  section,
  onSection,
  addressOf,
}: {
  section: SettingsSection;
  /** `replace`: swap the address instead of adding a step to the browser's history. */
  onSection: (next: SettingsSection, replace?: boolean) => void;
  /** The address of a section (so each tab is a real link, and what was open in it comes back). */
  addressOf: (section: SettingsSection) => AppSearch;
}) {
  // Sections the role gives no access to are hidden.
  const { permissions } = useMe();
  // Someone who can't see the user list only sees their own account there: name it that.
  const seesUsers = allows(permissions, "users", "view");
  const sections = SECTIONS.filter(
    (item) => !item.needs || allows(permissions, item.needs[0], item.needs[1]),
  ).map((item) =>
    item.id === "users" && !seesUsers
      ? {
          ...item,
          label: "Your account",
          description: "Your PortBee account: who you are signed in as, and your password.",
        }
      : item,
  );
  const storageManage = allows(permissions, "storage", "manage");
  const current = sections.find((item) => item.id === section) ?? sections[0];
  // A link to a section this role can't see shows the first one it can: keep the address honest.
  useEffect(() => {
    if (current && current.id !== section) onSection(current.id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the shown section differs
  }, [current?.id, section]);
  const tabRow = useRef<HTMLDivElement>(null);
  useOpenTabInView(tabRow, current.id);
  return (
    <div>
      <div
        ref={tabRow}
        role="tablist"
        aria-label="Settings"
        onKeyDown={onTabKeys}
        className={cn("mb-5", tabRowClass)}
      >
        {sections.map((item) => {
          const Icon = item.icon;
          const active = item.id === current.id;
          return (
            <Link
              key={item.id}
              to="/"
              search={addressOf(item.id)}
              // Only the exact address counts as this link's page (the router would otherwise mark the default
              // tool, whose address is empty, as open everywhere).
              activeOptions={{ exact: true }}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className={cn(
                tabClass,
                active
                  ? "border-accent font-medium text-fg"
                  : "border-transparent text-muted hover:text-fg",
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
              {item.label}
            </Link>
          );
        })}
      </div>
      <p className="mb-5 text-sm text-muted">{current.description}</p>
      {current.id === "users" ? (
        <UsersPanel />
      ) : current.id === "signin" ? (
        <div className="flex flex-col gap-8">
          <SsoPanel />
          <SignInPanel />
          <GroupRolesPanel />
        </div>
      ) : current.id === "roles" ? (
        <RolesPanel />
      ) : current.id === "https" ? (
        <HttpsPanel />
      ) : current.id === "license" ? (
        <LicensePanel />
      ) : current.id === "updates" ? (
        <div className="flex flex-col gap-5">
          <UpdatesPanel />
          <PowerPanel />
        </div>
      ) : current.id === "appearance" ? (
        <AppearancePanel />
      ) : current.id === "retention" ? (
        storageManage ? (
          <DataStorage />
        ) : (
          <ViewOnly>
            <DataStorage />
          </ViewOnly>
        )
      ) : (
        <AuditPanel />
      )}
    </div>
  );
}

/** Settings → Data storage: where things are kept, then how long. */
function DataStorage() {
  const [modes, setModes] = useState<{ backups: StorageMode; audit: StorageMode }>({
    backups: "local",
    audit: "local",
  });
  return (
    <div className="flex flex-col gap-8">
      <StoragePanel
        onChange={(page) =>
          setModes((prev) =>
            prev.backups === page.backups && prev.audit === page.audit
              ? prev
              : { backups: page.backups, audit: page.audit },
          )
        }
      />
      <RetentionPanel modes={modes} />
    </div>
  );
}

/** Shows a section with every control switched off, for roles that may look but not change. */
function ViewOnly({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-md border border-border bg-raised px-3 py-2 text-xs text-muted">
        Your role can look at this but not change it.
      </p>
      <fieldset disabled className="min-w-0">
        {children}
      </fieldset>
    </div>
  );
}
