import {
  ChevronRight,
  Folder,
  KeyRound,
  Pencil,
  Plus,
  Server,
  Trash2,
  User,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { deleteDeviceLogin, saveDeviceLogin, testDeviceLogin } from "@/lib/devices/functions";
import {
  devicesReached,
  groupTick,
  isTicked,
  toggleDevice,
  toggleGroup,
  type LoginTargets,
  type LoginView,
} from "@/lib/devices/logins";
import { buildTree, type TreeNode } from "@/lib/devices/tree";
import type { Inventory } from "@/lib/devices/types";
import { useDeviceLogins } from "@/lib/devices/use-logins";
import { friendlyError } from "@/lib/errors";
import { cn } from "@/lib/utils";

type Editing = { login: LoginView | null; scope: "shared" | "personal" };

/**
 * Devices → Logins: the usernames and passwords PortBee signs in to devices with, kept here and
 * used by every tool. Shared logins are for everyone (admins manage them); "only me" logins are
 * yours alone and come first for you. Passwords are stored encrypted and never shown again.
 */
export function LoginsPanel({
  inventory,
  canManageShared,
}: {
  inventory: Inventory;
  canManageShared: boolean;
}) {
  const { view, error: loadError, adopt } = useDeviceLogins();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const logins = view?.logins ?? [];
  const covered = view ? Object.values(view.coverage).filter(Boolean).length : 0;
  const total = inventory.devices.length;

  async function remove(login: LoginView) {
    setError(null);
    try {
      adopt(await deleteDeviceLogin({ data: { scope: login.scope, id: login.id } }));
      setNotice(`The login "${login.name}" is deleted.`);
      setRemoving(null);
      if (editing?.login?.id === login.id) setEditing(null);
    } catch (err) {
      setError(friendlyError(err, "Could not delete the login."));
    }
  }

  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <KeyRound className="size-4 text-accent" aria-hidden="true" />
          Logins
          {view ? (
            <span className="text-xs font-normal text-muted">
              {covered} of {total} devices have one
            </span>
          ) : null}
        </span>
      }
      actions={
        editing ? null : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              setEditing({ login: null, scope: canManageShared ? "shared" : "personal" })
            }
          >
            <Plus aria-hidden="true" />
            Login
          </Button>
        )
      }
      bodyClassName="p-0"
    >
      <p className="border-b border-border px-4 py-2.5 text-xs leading-relaxed text-muted">
        The logins PortBee uses to sign in to these devices, in every tool (MAC Lookup, Port
        Inspector, Config Backups, Buttons, IPAM). Put one on a group and every device inside uses
        it; untick a device to leave it out, so it can use another. Passwords are stored encrypted
        and never shown again.
      </p>
      {loadError ? (
        <p className="m-4 rounded-md bg-down/10 px-3 py-2 text-sm text-down">{loadError}</p>
      ) : null}
      {editing ? (
        <LoginEditor
          key={editing.login?.id ?? "new"}
          inventory={inventory}
          editing={editing}
          canManageShared={canManageShared}
          onCancel={() => setEditing(null)}
          onSaved={(next, name) => {
            adopt(next);
            setEditing(null);
            setNotice(`The login "${name}" is saved.`);
          }}
        />
      ) : null}
      {logins.length === 0 && !editing ? (
        <p className="px-4 py-4 text-sm text-muted">
          No logins yet. Add one, and put it on the groups or devices it signs in to.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {logins.map((login) => {
            const reach = devicesReached(inventory, login).length;
            const usedNow = view
              ? Object.values(view.coverage).filter((item) => item?.id === login.id).length
              : 0;
            const mayChange = login.scope === "personal" || canManageShared;
            return (
              <li
                key={`${login.scope}-${login.id}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                    {login.name}
                    <Badge className="gap-1">
                      {login.scope === "shared" ? (
                        <Users className="size-3" aria-hidden="true" />
                      ) : (
                        <User className="size-3" aria-hidden="true" />
                      )}
                      {login.scope === "shared" ? "Shared" : "Only me"}
                    </Badge>
                  </span>
                  <span className="text-xs text-muted">
                    <span className="font-mono">{login.username}</span> · on {reach}{" "}
                    {reach === 1 ? "device" : "devices"}
                    {usedNow !== reach
                      ? ` (used by ${usedNow}; another login comes first for the rest)`
                      : ""}
                  </span>
                </span>
                {mayChange ? (
                  removing === login.id ? (
                    <span className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-fg">Delete the login "{login.name}"?</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        onClick={() => void remove(login)}
                      >
                        Delete
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setRemoving(null)}
                      >
                        Keep
                      </Button>
                    </span>
                  ) : (
                    <span className="flex gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditing({ login, scope: login.scope })}
                      >
                        <Pencil aria-hidden="true" />
                        Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setRemoving(login.id)}
                      >
                        <Trash2 aria-hidden="true" />
                        Delete
                      </Button>
                    </span>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {error ? (
        <p className="m-4 rounded-md bg-down/10 px-3 py-2 text-sm text-down">{error}</p>
      ) : null}
      {notice && !error ? (
        <p className="m-4 rounded-md bg-up/10 px-3 py-2 text-sm text-up">{notice}</p>
      ) : null}
    </Panel>
  );
}

function LoginEditor({
  inventory,
  editing,
  canManageShared,
  onCancel,
  onSaved,
}: {
  inventory: Inventory;
  editing: Editing;
  canManageShared: boolean;
  onCancel: () => void;
  onSaved: (next: Awaited<ReturnType<typeof saveDeviceLogin>>, name: string) => void;
}) {
  const before = editing.login;
  const [scope, setScope] = useState(editing.scope);
  const [name, setName] = useState(before?.name ?? "");
  const [username, setUsername] = useState(before?.username ?? "");
  const [password, setPassword] = useState("");
  const [targets, setTargets] = useState<LoginTargets>(
    before
      ? { groups: before.groups, devices: before.devices, excluded: before.excluded }
      : { groups: [], devices: [], excluded: [] },
  );
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  const reached = useMemo(() => devicesReached(inventory, targets), [inventory, targets]);
  const [testIp, setTestIp] = useState<string>("");
  const testOn = reached.includes(testIp) ? testIp : (reached[0] ?? "");
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy("save");
    setError(null);
    try {
      const next = await saveDeviceLogin({
        data: {
          scope,
          id: before && before.scope === scope ? before.id : null,
          name,
          username,
          password,
          ...targets,
        },
      });
      onSaved(next, name.trim() || username.trim());
    } catch (err) {
      setError(friendlyError(err, "Could not save the login."));
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    setTested(null);
    try {
      setTested(
        await testDeviceLogin({
          data: {
            scope,
            id: before && before.scope === scope ? before.id : null,
            username,
            password,
            ip: testOn,
          },
        }),
      );
    } catch (err) {
      setTested({ ok: false, text: friendlyError(err, "The test failed.") });
    } finally {
      setBusy(null);
    }
  }

  const tree = useMemo(() => buildTree(inventory), [inventory]);
  const deviceName = (ip: string) => {
    const device = inventory.devices.find((item) => item.ip === ip);
    return device?.name ? `${device.name} (${ip})` : ip;
  };

  return (
    <form
      onSubmit={(event) => void save(event)}
      className="flex flex-col gap-4 border-b border-border bg-raised/40 px-4 py-4"
    >
      <p className="text-sm font-semibold text-fg">
        {before ? `Edit "${before.name}"` : "New login"}
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Name" hint="What it is, like Switch admin or Firewall read-only.">
          <Input
            ref={first}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
          />
        </Field>
        <Field label="Username">
          <Input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Field
          label="Password"
          hint={
            before ? "Leave empty to keep the saved one." : "Stored encrypted; never shown again."
          }
        >
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
        </Field>
      </div>
      <fieldset className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <legend className="mb-1.5 text-[13px] font-medium text-fg">Who uses it</legend>
        <label className={cn("flex items-start gap-2", !canManageShared && "opacity-50")}>
          <input
            type="radio"
            name="scope"
            checked={scope === "shared"}
            disabled={!canManageShared}
            onChange={() => setScope("shared")}
            className="mt-1"
          />
          <span>
            Shared
            <span className="block text-xs text-muted">
              {canManageShared
                ? "Everyone whose role can use the tools. Nobody can read the password."
                : "Only those who manage devices can add shared logins."}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="radio"
            name="scope"
            checked={scope === "personal"}
            onChange={() => setScope("personal")}
            className="mt-1"
          />
          <span>
            Only me
            <span className="block text-xs text-muted">
              Yours alone; comes before the shared logins for you.
            </span>
          </span>
        </label>
      </fieldset>
      <div>
        <p className="mb-1.5 text-[13px] font-medium text-fg">
          Use on{" "}
          <span className="font-normal text-muted">
            · {reached.length} of {inventory.devices.length} devices
          </span>
        </p>
        <p className="mb-2 text-xs text-muted">
          Tick a group for every device inside it (and any added there later). Untick a device to
          leave it out, so another login can cover it.
        </p>
        <div
          className="max-h-80 overflow-auto rounded-md border border-border bg-surface p-2"
          role="group"
          aria-label="Devices this login is used on"
        >
          {tree.devices.map((device) => (
            <DeviceTick
              key={device.ip}
              inventory={inventory}
              targets={targets}
              ip={device.ip}
              label={device.name || device.ip}
              sub={device.name ? device.ip : ""}
              depth={0}
              onChange={setTargets}
            />
          ))}
          {tree.groups.map((node) => (
            <GroupTick
              key={node.group.id}
              inventory={inventory}
              node={node}
              targets={targets}
              onChange={setTargets}
            />
          ))}
          {inventory.devices.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted">No devices yet.</p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">Test it on</span>
        <select
          value={testOn}
          onChange={(event) => setTestIp(event.target.value)}
          disabled={!reached.length}
          aria-label="Device to test the login on"
          className="h-8 max-w-64 rounded-md border border-field bg-surface px-2 text-xs text-fg"
        >
          {reached.length ? (
            reached.map((ip) => (
              <option key={ip} value={ip}>
                {deviceName(ip)}
              </option>
            ))
          ) : (
            <option value="">Tick a device first</option>
          )}
        </select>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy !== null || !testOn || !username.trim() || (!password && !before)}
          onClick={() => void test()}
        >
          {busy === "test" ? "Testing…" : "Test connection"}
        </Button>
        {tested ? (
          <span className={cn("text-xs", tested.ok ? "text-up" : "text-down")}>{tested.text}</span>
        ) : null}
      </div>
      {error ? <p className="rounded-md bg-down/10 px-3 py-2 text-sm text-down">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={busy !== null || !username.trim() || (!before && !password)}
          whyDisabled={
            busy === null &&
            (!username.trim()
              ? "Type the username first."
              : !before && !password
                ? "Type the password first."
                : null)
          }
        >
          {busy === "save" ? "Saving…" : "Save login"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function GroupTick({
  inventory,
  node,
  targets,
  onChange,
}: {
  inventory: Inventory;
  node: TreeNode;
  targets: LoginTargets;
  onChange: (next: LoginTargets) => void;
}) {
  const [open, setOpen] = useState(true);
  const state = groupTick(inventory, targets, node.group.id);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === "some";
  }, [state]);
  return (
    <div>
      <div
        className="flex items-center gap-1.5 rounded py-1 pr-1 hover:bg-raised"
        style={{ paddingLeft: `${0.25 + node.depth * 1.25}rem` }}
      >
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-label={open ? `Fold ${node.group.name}` : `Unfold ${node.group.name}`}
          aria-expanded={open}
          className="text-muted hover:text-fg"
        >
          <ChevronRight
            className={cn("size-3.5 transition-transform", open && "rotate-90")}
            aria-hidden="true"
          />
        </button>
        <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          <input
            ref={box}
            type="checkbox"
            checked={state === "all"}
            onChange={() => onChange(toggleGroup(inventory, targets, node.group.id))}
            className="size-4"
          />
          <Folder className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          <span className="truncate font-medium text-fg">{node.group.name}</span>
        </label>
      </div>
      {open ? (
        <>
          {node.devices.map((device) => (
            <DeviceTick
              key={device.ip}
              inventory={inventory}
              targets={targets}
              ip={device.ip}
              label={device.name || device.ip}
              sub={device.name ? device.ip : ""}
              depth={node.depth + 1}
              onChange={onChange}
            />
          ))}
          {node.children.map((child) => (
            <GroupTick
              key={child.group.id}
              inventory={inventory}
              node={child}
              targets={targets}
              onChange={onChange}
            />
          ))}
        </>
      ) : null}
    </div>
  );
}

function DeviceTick({
  inventory,
  targets,
  ip,
  label,
  sub,
  depth,
  onChange,
}: {
  inventory: Inventory;
  targets: LoginTargets;
  ip: string;
  label: string;
  sub: string;
  depth: number;
  onChange: (next: LoginTargets) => void;
}) {
  const left = targets.excluded.includes(ip);
  return (
    <label
      className="flex items-center gap-2 rounded py-1 pr-1 text-sm hover:bg-raised"
      style={{ paddingLeft: `${1.5 + depth * 1.25}rem` }}
    >
      <input
        type="checkbox"
        checked={isTicked(inventory, targets, ip)}
        onChange={() => onChange(toggleDevice(inventory, targets, ip))}
        className="size-4"
      />
      <Server className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 truncate text-fg">{label}</span>
      {sub ? <span className="shrink-0 font-mono text-xs text-muted">{sub}</span> : null}
      {left ? <span className="shrink-0 text-[11px] text-idle">left out</span> : null}
    </label>
  );
}
