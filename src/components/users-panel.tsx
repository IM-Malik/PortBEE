import { UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { ROLE_NAMES, type UserRow } from "@/lib/users/types";
import { useCan } from "@/lib/users/me";
import {
  changeUserPassword,
  changeUserRole,
  createUser,
  deleteUser,
  getUsers,
  type RoleOption,
} from "@/lib/users/functions";
import { selectClass } from "@/components/ipam/styles";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { formatDate } from "@/lib/dates";

const MIN = 10;

const message = (err: unknown, fallback: string) => friendlyError(err, fallback);

function shortDate(iso: string | null) {
  return formatDate(iso);
}

/** Checks a new password and its repeat before anything is sent. */
function passwordProblem(password: string, repeat: string): string | null {
  if (password.length < MIN) return `Use a password of at least ${MIN} characters.`;
  if (password !== repeat) return "The two passwords do not match.";
  return null;
}

export function UsersPanel() {
  const [me, setMe] = useState<string | null>(null);
  // Roles are a Pro feature. Without it everyone is an admin and the role controls are locked.
  const [rolesOn, setRolesOn] = useState(false);
  const [newRole, setNewRole] = useState<string>("admin");
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [canManage, setCanManage] = useState(false);
  const canView = useCan("users", "view");
  const [roleBusy, setRoleBusy] = useState<string | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [show, setShow] = useState(false);
  const [adding, setAdding] = useState(false);

  // Which row is open, and for what.
  const [open, setOpen] = useState<{ user: string; action: "password" | "remove" } | null>(null);

  useEffect(() => {
    void getUsers()
      .then((result) => {
        setMe(result.me);
        setRolesOn(result.rolesOn);
        setUsers(result.users);
        setRoles(result.roles);
        setCanManage(result.canManage);
      })
      .catch((err: unknown) => setError(message(err, "Could not load users.")));
  }, []);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    const problem = passwordProblem(password, repeat);
    if (problem) {
      setError(problem);
      return;
    }
    setAdding(true);
    try {
      setUsers(
        await createUser({ data: { username, password, role: rolesOn ? newRole : "admin" } }),
      );
      setNotice(`${username.trim()} can now sign in.`);
      setUsername("");
      setPassword("");
      setRepeat("");
    } catch (err) {
      setError(message(err, "Could not add the user."));
    } finally {
      setAdding(false);
    }
  }

  async function changeRole(user: string, role: string) {
    setRoleBusy(user);
    setError(null);
    setNotice(null);
    try {
      setUsers(await changeUserRole({ data: { username: user, role } }));
      setNotice(
        `${user} now has the role ${roles.find((item) => item.id === role)?.name ?? role}.`,
      );
    } catch (err) {
      setError(message(err, "Could not change the role."));
    } finally {
      setRoleBusy(null);
    }
  }

  // "Users & roles" at Admin manages users; at View, the list is shown without controls.
  const isAdmin = canManage;
  const seesAll = canManage || canView;

  return (
    <div
      className={
        seesAll
          ? "grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]"
          : "grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-5"
      }
    >
      <Panel title={seesAll ? `Users (${users.length})` : "Your account"} bodyClassName="p-0">
        {error ? (
          <p className="m-4 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="m-4 rounded-md border border-up/30 bg-up/10 px-3 py-2 text-sm text-up">
            {notice}
          </p>
        ) : null}
        <ul className="divide-y divide-border">
          {users.map((user) => {
            const isMe = user.username === me;
            const rowOpen = open?.user === user.username ? open.action : null;
            return (
              <li key={user.username} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <span className="font-medium text-fg">{user.username}</span>
                  {isMe ? <Badge variant="accent">You</Badge> : null}
                  {user.source === "directory" ? (
                    <Badge title="Signs in with the company directory. Role comes from directory groups.">
                      Directory
                    </Badge>
                  ) : null}
                  {user.source === "sso" ? (
                    <Badge title="Signs in with single sign-on. Role comes from groups.">SSO</Badge>
                  ) : null}
                  <span className="text-xs text-muted">Added {shortDate(user.created)}</span>
                  <span className="ml-auto flex flex-wrap items-center gap-1">
                    {user.owner || isMe || !isAdmin || user.source !== "local" ? (
                      <Badge>
                        {user.owner ? ROLE_NAMES.owner : rolesOn ? user.roleName : ROLE_NAMES.admin}
                      </Badge>
                    ) : (
                      <select
                        aria-label={`Role of ${user.username}`}
                        value={rolesOn ? user.role : "admin"}
                        disabled={!rolesOn || roleBusy === user.username}
                        title={
                          rolesOn ? undefined : "Read-only users need PortBee Pro or Enterprise."
                        }
                        onChange={(event) => void changeRole(user.username, event.target.value)}
                        className={cn(selectClass, "h-8 w-auto py-0 text-xs")}
                      >
                        {roles.map((role) => (
                          <option key={role.id} value={role.id}>
                            {role.name}
                          </option>
                        ))}
                        {roles.some((role) => role.id === user.role) ? null : (
                          <option value={user.role}>{user.roleName}</option>
                        )}
                      </select>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      className={
                        (isMe || isAdmin) && user.source === "local" ? undefined : "hidden"
                      }
                      variant={rowOpen === "password" ? "secondary" : "ghost"}
                      onClick={() =>
                        setOpen(
                          rowOpen === "password"
                            ? null
                            : { user: user.username, action: "password" },
                        )
                      }
                    >
                      {isMe ? "Change password" : "Reset password"}
                    </Button>
                    {isAdmin && !isMe && !user.owner ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={rowOpen === "remove" ? "secondary" : "ghost"}
                        disabled={users.length <= 1}
                        onClick={() =>
                          setOpen(
                            rowOpen === "remove" ? null : { user: user.username, action: "remove" },
                          )
                        }
                      >
                        Delete
                      </Button>
                    ) : null}
                  </span>
                </div>
                {rowOpen === "password" ? (
                  <PasswordForm
                    username={user.username}
                    isMe={isMe}
                    onDone={(next, text) => {
                      setUsers(next);
                      setOpen(null);
                      setError(null);
                      setNotice(text);
                    }}
                  />
                ) : null}
                {rowOpen === "remove" ? (
                  <RemoveConfirm
                    username={user.username}
                    onCancel={() => setOpen(null)}
                    onDone={(next) => {
                      setUsers(next);
                      setOpen(null);
                      setError(null);
                      setNotice(`${user.username} was deleted and signed out.`);
                    }}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      </Panel>

      <Panel title="Add a user" className={isAdmin ? undefined : "hidden"}>
        <form className="flex flex-col gap-3" onSubmit={(event) => void add(event)}>
          <Field label="Username" hint="Letters, digits, dots, dashes, underscores or @.">
            <Input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field
            label="Password"
            hint={`At least ${MIN} characters. Give it to the person privately.`}
          >
            <Input
              type={show ? "text" : "password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <Field label="Repeat password">
            <Input
              type={show ? "text" : "password"}
              value={repeat}
              onChange={(event) => setRepeat(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={show}
              onChange={(event) => setShow(event.target.checked)}
              className="size-3.5"
            />
            Show passwords
          </label>
          <Field
            label="Role"
            hint={
              rolesOn
                ? "Create your own roles in Settings → Roles."
                : "Other roles need PortBee Pro or Enterprise."
            }
          >
            <select
              value={rolesOn ? newRole : "admin"}
              disabled={!rolesOn}
              onChange={(event) => setNewRole(event.target.value)}
              className={selectClass}
            >
              {roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.id === "admin"
                    ? "Admin: can change everything"
                    : role.id === "viewer"
                      ? "Read-only: can look, cannot change"
                      : role.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={adding || !username.trim() || !password}
              whyDisabled={
                !adding && (!username.trim() ? "Type a username first." : "Type a password first.")
              }
            >
              <UserPlus aria-hidden="true" />
              {adding ? "Adding…" : "Add user"}
            </Button>
          </div>
          <p className="text-xs leading-relaxed text-muted">
            Admins can use every tool, change saved data and manage users. Only the owner can change
            the license. Tools sign in to each device with its device login, set in Devices →
            Logins: a shared login, or a person's own login (encrypted on the PortBee server).
          </p>
        </form>
      </Panel>
    </div>
  );
}

export function PasswordForm({
  username,
  isMe,
  onDone,
}: {
  username: string;
  isMe: boolean;
  onDone: (users: UserRow[], notice: string) => void;
}) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const problem = passwordProblem(password, repeat);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const users = await changeUserPassword({
        data: { username, password, current: isMe ? current : undefined },
      });
      onDone(
        users,
        isMe
          ? "Your password was changed."
          : `${username}'s password was reset. They are signed out everywhere.`,
      );
    } catch (err) {
      setError(message(err, "Could not change the password."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="mt-3 grid gap-3 rounded-md border border-border bg-raised/50 p-3 sm:grid-cols-2"
      onSubmit={(event) => void save(event)}
    >
      {isMe ? (
        <Field label="Current password" className="sm:col-span-2">
          <Input
            type="password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            autoComplete="current-password"
          />
        </Field>
      ) : null}
      <Field label="New password">
        <Input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
        />
      </Field>
      <Field label="Repeat new password">
        <Input
          type="password"
          value={repeat}
          onChange={(event) => setRepeat(event.target.value)}
          autoComplete="new-password"
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" size="sm" disabled={busy || !password}>
          {busy ? "Saving…" : isMe ? "Change password" : "Reset password"}
        </Button>
        {error ? <span className="text-xs text-down">{error}</span> : null}
      </div>
    </form>
  );
}

function RemoveConfirm({
  username,
  onCancel,
  onDone,
}: {
  username: string;
  onCancel: () => void;
  onDone: (users: UserRow[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-xs text-down">
      <span className="flex-1">
        Delete the account {username}? They are signed out right away and can no longer sign in.
      </span>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void deleteUser({ data: { username } })
            .then(onDone)
            .catch((err: unknown) => setError(message(err, "Could not delete the account.")))
            .finally(() => setBusy(false));
        }}
      >
        Delete
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
        Keep
      </Button>
      {error ? <span className="w-full">{error}</span> : null}
    </div>
  );
}
