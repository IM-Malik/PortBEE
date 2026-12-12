import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Check,
  ChevronDown,
  ChevronRight,
  KeyRound,
  LogOut,
  Palette,
  ScrollText,
  Settings,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { PasswordForm } from "@/components/users-panel";
import { applyTheme } from "@/lib/appearance/apply";
import { getAppearance, setMyTheme } from "@/lib/appearance/functions";
import { THEMES, themeName, type ThemeId } from "@/lib/appearance/types";
import { useLicense } from "@/lib/license/use-license";
import { ROLE_NAMES, type Role } from "@/lib/users/types";
import { cn } from "@/lib/utils";

const item =
  "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-fg outline-none select-none data-[highlighted]:bg-raised data-[disabled]:cursor-default data-[disabled]:opacity-50";
const content =
  "pn-panel pn-menu z-50 min-w-64 rounded-lg border border-border-strong bg-surface p-1.5 shadow-lg";

const SOURCE_NOTE = {
  directory: "Signs in with Active Directory",
  sso: "Signs in with single sign-on",
} as const;

function initials(name: string): string {
  const parts = name
    .replace(/@.*$/, "")
    .split(/[\s._-]+/)
    .filter(Boolean);
  const text = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? name).slice(0, 1);
  return text.toUpperCase();
}

/**
 * The signed-in person, top right: who they are, their look, their password, Settings and
 * signing out.
 */
export function ProfileMenu({
  username,
  role,
  roleName,
  source,
  onSettings,
  onLicense,
  onLogout,
}: {
  username: string;
  role: Role;
  roleName?: string;
  source: "local" | "directory" | "sso";
  onSettings: () => void;
  onLicense: () => void;
  onLogout: () => void;
}) {
  const license = useLicense();
  const [look, setLook] = useState<{ theme: ThemeId } | null>(null);
  const [password, setPassword] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  function loadLook(open: boolean) {
    if (!open) return;
    void getAppearance()
      .then((result) => setLook({ theme: result.theme }))
      .catch(() => undefined);
  }

  async function pick(theme: ThemeId) {
    setLook({ theme });
    applyTheme(theme);
    try {
      const result = await setMyTheme({ data: { theme } });
      applyTheme(result.theme);
    } catch {
      // The look still changed on this screen; it just wasn't saved.
    }
  }

  return (
    <>
      <DropdownMenu.Root onOpenChange={loadLook}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label={`Account: ${username}`}
            className="pn-profile flex h-9 items-center gap-2 rounded-full border border-border bg-surface py-1 pr-2.5 pl-1 text-sm text-fg transition-colors hover:bg-raised data-[state=open]:bg-raised"
          >
            <span className="pn-avatar flex size-7 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">
              {initials(username)}
            </span>
            <span className="hidden max-w-36 truncate font-medium sm:inline">{username}</span>
            <ChevronDown className="size-3.5 text-muted" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={8} className={content}>
            <div className="flex items-center gap-3 px-2.5 pt-2 pb-3">
              <span className="pn-avatar flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent">
                {initials(username)}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold text-fg">{username}</span>
                <span className="text-xs text-muted">
                  {roleName ?? ROLE_NAMES[role] ?? "Custom role"}
                  {source !== "local" ? ` · ${SOURCE_NOTE[source]}` : ""}
                </span>
              </span>
            </div>
            <DropdownMenu.Separator className="-mx-1.5 my-1 h-px bg-border" />

            {source === "local" ? (
              <DropdownMenu.Item className={item} onSelect={() => setPassword(true)}>
                <KeyRound className="size-4 text-muted" aria-hidden="true" />
                Change my password
              </DropdownMenu.Item>
            ) : null}

            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger className={cn(item, "data-[state=open]:bg-raised")}>
                <Palette className="size-4 text-muted" aria-hidden="true" />
                Theme
                <span className="ml-auto flex items-center gap-1 text-xs text-muted">
                  {look ? themeName(look.theme) : ""}
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                </span>
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent sideOffset={6} className={cn(content, "min-w-56")}>
                  <DropdownMenu.RadioGroup
                    value={look?.theme ?? ""}
                    onValueChange={(value) => void pick(value as ThemeId)}
                  >
                    {THEMES.map((theme) => (
                      <DropdownMenu.RadioItem
                        key={theme.id}
                        value={theme.id}
                        className={item}
                        onSelect={(event) => event.preventDefault()}
                      >
                        <span className="flex size-4 items-center justify-center">
                          <DropdownMenu.ItemIndicator>
                            <Check className="size-4 text-accent" aria-hidden="true" />
                          </DropdownMenu.ItemIndicator>
                        </span>
                        {theme.name}
                      </DropdownMenu.RadioItem>
                    ))}
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>

            <DropdownMenu.Item className={item} onSelect={onSettings}>
              <Settings className="size-4 text-muted" aria-hidden="true" />
              Settings
            </DropdownMenu.Item>
            <DropdownMenu.Item className={item} onSelect={onLicense}>
              <ScrollText className="size-4 text-muted" aria-hidden="true" />
              License
              <span className="ml-auto truncate pl-3 text-xs text-muted">
                {license.limits.name}
              </span>
            </DropdownMenu.Item>

            <DropdownMenu.Separator className="-mx-1.5 my-1 h-px bg-border" />
            <DropdownMenu.Item
              className={cn(item, "text-down data-[highlighted]:bg-down/10")}
              onSelect={onLogout}
            >
              <LogOut className="size-4" aria-hidden="true" />
              Sign out
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      {password ? (
        <PasswordDialog
          username={username}
          onClose={() => setPassword(false)}
          onDone={(text) => {
            setPassword(false);
            setNotice(text);
          }}
        />
      ) : null}
      {notice ? (
        <div
          role="status"
          className="fixed right-4 bottom-4 z-50 flex items-center gap-3 rounded-md border border-up/30 bg-surface px-3 py-2 text-sm text-up shadow-lg"
        >
          {notice}
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
            className="text-muted hover:text-fg"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </>
  );
}

function PasswordDialog({
  username,
  onClose,
  onDone,
}: {
  username: string;
  onClose: () => void;
  onDone: (notice: string) => void;
}) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[12vh]"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Change my password"
        className="pn-panel w-full max-w-md rounded-lg border border-border bg-surface p-4 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg">Change my password</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        <PasswordForm username={username} isMe onDone={(_users, notice) => onDone(notice)} />
      </div>
    </div>
  );
}
