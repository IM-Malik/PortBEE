import { ArrowDown, ArrowUp, LogIn, Plus, Search, SearchCheck, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import { tableHead, tableWrap, td, th } from "@/components/ui/table";
import { friendlyError } from "@/lib/errors";
import { ssoTestStart } from "@/lib/gate/functions";
import {
  checkGroupRoles,
  findDirectoryGroups,
  getGroupRoles,
  saveGroupRolesFn,
  type GroupCheck,
  type GroupRolesView,
} from "@/lib/users/group-functions";
import { MAX_GROUP_ROWS, sourceOf, type GroupRole } from "@/lib/users/group-roles";
import { cn } from "@/lib/utils";

const select = "h-8 w-full min-w-0 rounded-md border border-field bg-surface px-2 text-sm text-fg";
const same = (a: GroupRole[], b: GroupRole[]) => JSON.stringify(a) === JSON.stringify(b);
/** Each row's method comes from how its group is written (a DN is a directory group). */
const tidy = (rows: GroupRole[]) => rows.map((row) => ({ ...row, source: sourceOf(row.group) }));
const KIND = {
  directory: "Directory group",
  sso: "SSO group",
  both: "Directory and SSO",
} as const;
type Found = { name: string; dn: string; description: string };

/**
 * Groups and roles: one ordered table that gives directory and SSO groups any role, built-in or
 * custom. The row nearest the top wins when someone is in several listed groups.
 */
export function GroupRolesPanel() {
  const [view, setView] = useState<GroupRolesView | null>(null);
  const [rows, setRows] = useState<GroupRole[]>([]);
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [method, setMethod] = useState<"directory" | "sso">("directory");
  const [groups, setGroups] = useState("");
  const [check, setCheck] = useState<GroupCheck | null>(null);
  const [testNote, setTestNote] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [paste, setPaste] = useState(false);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ groups: Found[]; more: boolean } | null>(null);
  const [findNote, setFindNote] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    void getGroupRoles()
      .then((next) => {
        setView({ ...next, rows: tidy(next.rows) });
        setRows(tidy(next.rows));
        if (!next.directoryReady && next.ssoTestable) setMethod("sso");
      })
      .catch((err: unknown) =>
        setNote({ ok: false, text: friendlyError(err, "Could not load the groups.") }),
      );
  }, []);

  if (!view) return note ? <p className="text-sm text-down">{note.text}</p> : null;
  if (!view.unlocked) return null;

  const changed = !same(rows, view.rows);
  const roleName = (id: string) => view.roles.find((role) => role.id === id)?.name;

  const update = (index: number, patch: Partial<GroupRole>) => {
    setCheck(null);
    setRows(tidy(rows.map((row, at) => (at === index ? { ...row, ...patch } : row))));
  };
  const move = (index: number, by: -1 | 1) => {
    const to = index + by;
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[index], next[to]] = [next[to], next[index]];
    setCheck(null);
    setRows(next);
  };
  const remove = (index: number) => {
    setCheck(null);
    setRows(rows.filter((_, at) => at !== index));
  };
  const add = () => setRows([...rows, { group: "", label: "", role: "viewer", source: "sso" }]);
  const listed = (dn: string) =>
    rows.some((row) => row.source === "directory" && sameDnLoose(row.group, dn));
  const addFound = (group: Found) => {
    setCheck(null);
    setRows([...rows, { group: group.dn, label: group.name, role: "viewer", source: "directory" }]);
  };

  async function find() {
    setSearching(true);
    setFindNote(null);
    try {
      const next = await findDirectoryGroups({ data: { query } });
      setFound(next);
      if (!next.groups.length)
        setFindNote(
          query.trim() ? `No group name contains "${query.trim()}".` : "No groups found.",
        );
    } catch (err) {
      setFound(null);
      setFindNote(friendlyError(err, "Could not search the directory."));
    } finally {
      setSearching(false);
    }
  }

  async function save() {
    setBusy("save");
    setNote(null);
    try {
      const next = await saveGroupRolesFn({ data: { rows: tidy(rows) } });
      setView({ ...next, rows: tidy(next.rows) });
      setRows(tidy(next.rows));
      setNote({ ok: true, text: "Saved. It applies the next time each person signs in." });
    } catch (err) {
      setNote({ ok: false, text: friendlyError(err, "Could not save the groups. Try again.") });
    } finally {
      setBusy(null);
    }
  }

  /**
   * Test SSO sign-in: a real sign-in at the provider, in its own window, that signs nobody in to
   * PortBee. The window opens first (straight from the click, so it isn't blocked as a pop-up).
   */
  async function ssoTest() {
    setTestNote(null);
    const win = window.open("about:blank", "portbee-sso-test", "width=720,height=820");
    try {
      const { url } = await ssoTestStart();
      if (win) win.location.href = url;
      else window.location.href = url;
      setTestNote(
        "Sign in in the new window with the account to test. It shows what the provider sent and the role it would get.",
      );
    } catch (err) {
      win?.close();
      setTestNote(friendlyError(err, "Could not start the test."));
    }
  }

  async function runCheck() {
    setBusy("check");
    setCheck(null);
    try {
      setCheck(
        await checkGroupRoles({
          data: {
            rows: tidy(rows),
            method,
            username: method === "directory" && !paste ? username : undefined,
            groups: groups
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean),
          },
        }),
      );
    } catch (err) {
      setCheck({
        role: null,
        roleName: null,
        rowNumber: null,
        text: friendlyError(err, "Could not check this person. Try again."),
      });
    } finally {
      setBusy(null);
    }
  }

  const usable = method === "directory" && !paste ? username.trim() : groups.trim();

  return (
    <div className="flex flex-col gap-5">
      <Panel title="Groups and roles">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex max-w-3xl flex-col gap-2 text-xs leading-relaxed text-muted">
            <p>
              Decides who can sign in with their company account, and what they can do. Each row
              says: <span className="text-fg">people in this group get this role</span>. People in
              none of these groups can&apos;t sign in, unless SSO is set to let everyone from the
              provider in.
            </p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                Add a row for each group that should use PortBee.{" "}
                {view.directoryReady ? (
                  <>
                    For Active Directory or LDAP, click <span className="text-fg">Find group</span>{" "}
                    and pick it.{" "}
                  </>
                ) : (
                  <>For Active Directory or LDAP, type the group&apos;s full DN. </>
                )}
                For SSO, paste the group&apos;s Object ID (Entra: Groups, open the group, Object ID)
                or its name (Okta, Google), and type a name you will recognise next to it.
              </li>
              <li>
                Pick the role it gets. If Admin or Read-only don&apos;t fit, create a role in
                Settings → Roles first.
              </li>
              <li>
                Someone in more than one listed group gets the role of the{" "}
                <span className="text-fg">highest row</span>. Put the groups with the most access at
                the top, and use the arrows to move rows.
              </li>
              <li>Save, then try a real person in &quot;Check one person&quot; below.</li>
            </ol>
          </div>

          {rows.length ? (
            <div className={cn(tableWrap, "relative -mx-4")}>
              <table className="w-full min-w-[760px] text-sm">
                <thead className={tableHead}>
                  <tr className="text-left">
                    <th className={cn(th, "w-10")}>#</th>
                    <th className={cn(th, "min-w-64")}>Group</th>
                    <th className={cn(th, "w-52")}>Name (for you)</th>
                    <th className={cn(th, "w-44")}>Gets role</th>
                    <th className={cn(th, "w-28")}>
                      <span className="sr-only">Order and remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr
                      key={index}
                      className={cn(
                        "border-t border-border align-top",
                        check?.rowNumber === index + 1 && "bg-accent/10",
                      )}
                    >
                      <td className={cn(td, "py-3 font-mono text-xs text-muted")}>{index + 1}</td>
                      <td className={cn(td, "py-2")}>
                        <Input
                          value={row.group}
                          onChange={(event) => update(index, { group: event.target.value })}
                          spellCheck={false}
                          aria-label={`Group, row ${index + 1}`}
                          aria-describedby={`group-kind-${index}`}
                          placeholder="Directory DN, Entra Object ID or group name"
                          className="h-8 font-mono text-xs"
                        />
                        <p id={`group-kind-${index}`} className="mt-1 text-xs text-muted">
                          {row.group.trim()
                            ? `${KIND[row.source]}${
                                row.source === "directory"
                                  ? ""
                                  : " (sent by the SSO provider at sign-in)"
                              }`
                            : "A DN is a directory group; anything else is an SSO group."}
                        </p>
                      </td>
                      <td className={cn(td, "py-2")}>
                        <Input
                          value={row.label}
                          onChange={(event) => update(index, { label: event.target.value })}
                          aria-label={`Name, row ${index + 1}`}
                          placeholder={row.source === "sso" ? "e.g. Network team" : "Optional"}
                          className="h-8"
                        />
                      </td>
                      <td className={cn(td, "py-2")}>
                        <select
                          value={row.role}
                          onChange={(event) => update(index, { role: event.target.value })}
                          aria-label={`Role, row ${index + 1}`}
                          className={cn(select, !roleName(row.role) && "border-down text-down")}
                        >
                          {roleName(row.role) ? null : (
                            <option value={row.role}>Removed role: choose another</option>
                          )}
                          {view.roles.map((role) => (
                            <option key={role.id} value={role.id}>
                              {role.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className={cn(td, "py-2")}>
                        <div className="flex justify-end gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                            aria-label={`Move row ${index + 1} up`}
                            title="Move up"
                          >
                            <ArrowUp aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            disabled={index === rows.length - 1}
                            onClick={() => move(index, 1)}
                            aria-label={`Move row ${index + 1} down`}
                            title="Move down"
                          >
                            <ArrowDown aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8 hover:text-down"
                            onClick={() => remove(index)}
                            aria-label={`Remove row ${index + 1}`}
                            title="Remove"
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-sm text-muted">
              No groups yet, so nobody can sign in with a company account. Add one for each group
              that should use PortBee.
            </p>
          )}

          {finding ? (
            <div className="flex max-w-3xl flex-col gap-3 rounded-md border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium text-fg">Find a directory group</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  onClick={() => {
                    setFinding(false);
                    setFound(null);
                    setFindNote(null);
                  }}
                  aria-label="Close Find group"
                  title="Close"
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void find();
                    }
                  }}
                  placeholder="Part of the group's name, or leave empty for all"
                  aria-label="Group name contains"
                  className="h-9 min-w-0 flex-1"
                  autoFocus
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={searching}
                  onClick={() => void find()}
                >
                  <Search aria-hidden="true" />
                  {searching ? "Searching…" : "Search"}
                </Button>
              </div>
              {findNote ? (
                <p className="text-sm text-muted" role="status">
                  {findNote}
                </p>
              ) : null}
              {found?.groups.length ? (
                <ul className="flex max-h-72 flex-col divide-y divide-border overflow-y-auto">
                  {found.groups.map((group) => (
                    <li key={group.dn} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm text-fg">
                          {group.name}
                          {group.description ? (
                            <span className="text-muted"> · {group.description}</span>
                          ) : null}
                        </p>
                        <p className="truncate font-mono text-xs text-muted" title={group.dn}>
                          {group.dn}
                        </p>
                      </div>
                      {listed(group.dn) ? (
                        <span className="shrink-0 text-xs text-muted">In the table</span>
                      ) : (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="shrink-0"
                          disabled={rows.length >= MAX_GROUP_ROWS}
                          onClick={() => addFound(group)}
                          aria-label={`Add ${group.name}`}
                        >
                          <Plus aria-hidden="true" />
                          Add
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {found?.more ? (
                <p className="text-xs text-muted">
                  Showing the first {found.groups.length}. Type more of the name to narrow it down.
                </p>
              ) : null}
              <p className="text-xs text-muted">
                New rows get Read-only; change the role in the table, then Save.
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            {view.directoryReady && !finding ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setFinding(true)}
                disabled={rows.length >= MAX_GROUP_ROWS}
              >
                <Search aria-hidden="true" />
                Find group
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={add}
              disabled={rows.length >= MAX_GROUP_ROWS}
            >
              <Plus aria-hidden="true" />
              {view.directoryReady ? "Type a group" : "Add group"}
            </Button>
            <Button type="submit" disabled={busy !== null || !changed}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
            {changed ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy !== null}
                onClick={() => {
                  setRows(view.rows);
                  setCheck(null);
                  setNote(null);
                }}
              >
                Undo changes
              </Button>
            ) : null}
            {note ? (
              <span className={cn("text-sm", note.ok ? "text-up" : "text-down")}>{note.text}</span>
            ) : changed ? (
              <span className="text-sm text-muted">Not saved yet.</span>
            ) : null}
          </div>
        </form>
      </Panel>

      <Panel title="Check one person">
        <form
          className="flex max-w-2xl flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void runCheck();
          }}
        >
          <p className="text-xs leading-relaxed text-muted">
            See the role someone would sign in with, and which row decides it, using the table as it
            is above, even before you save. Nobody is signed in.
          </p>
          <Field label="Signs in with">
            <select
              value={method}
              onChange={(event) => {
                setMethod(event.target.value === "sso" ? "sso" : "directory");
                setCheck(null);
              }}
              className={cn(select, "h-9")}
            >
              <option value="directory">Directory (LDAP / Active Directory)</option>
              <option value="sso">SSO</option>
            </select>
          </Field>

          {method === "sso" && view.ssoTestable ? (
            <div className="flex flex-col gap-2">
              <p className="text-xs leading-relaxed text-muted">
                The easiest way: sign in at the SSO provider with the account to check (Microsoft
                lets you pick another account). PortBee shows the groups the provider really sent
                and the role they would get, using the saved table. It works before SSO is switched
                on.
              </p>
              <div>
                <Button type="button" onClick={() => void ssoTest()}>
                  <LogIn aria-hidden="true" />
                  Test SSO sign-in
                </Button>
              </div>
              {testNote ? <p className="text-xs text-muted">{testNote}</p> : null}
            </div>
          ) : null}

          {method === "directory" && view.directoryReady && !paste ? (
            <Field label="Their username" hint="Looked up with the service account; no password.">
              <Input
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  setCheck(null);
                }}
                spellCheck={false}
                autoComplete="off"
                className="h-9"
              />
            </Field>
          ) : (
            <Field
              label={
                method === "sso" && view.ssoTestable ? "Or paste their groups" : "Their groups"
              }
              hint={
                method === "directory"
                  ? "One group DN per line, as memberOf lists them."
                  : "One per line, as the provider sends them (Entra: Object IDs)."
              }
            >
              <Textarea
                value={groups}
                onChange={(event) => {
                  setGroups(event.target.value);
                  setCheck(null);
                }}
                rows={4}
                spellCheck={false}
                className="font-mono text-xs"
              />
            </Field>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="secondary" disabled={busy !== null || !usable}>
              <SearchCheck aria-hidden="true" />
              {busy === "check" ? "Checking…" : "Check"}
            </Button>
            {method === "directory" && view.directoryReady ? (
              <button
                type="button"
                className="text-xs text-muted underline underline-offset-2 hover:text-fg"
                onClick={() => {
                  setPaste(!paste);
                  setCheck(null);
                }}
              >
                {paste ? "Look up a username instead" : "Paste their groups instead"}
              </button>
            ) : null}
          </div>
          {check ? (
            <div className="flex flex-col gap-2" role="status">
              <p className={cn("text-sm leading-relaxed", check.role ? "text-fg" : "text-down")}>
                {check.text}
              </p>
              {check.found ? (
                <details className="text-xs text-muted">
                  <summary className="cursor-pointer">
                    Their groups in the directory ({check.found.length})
                  </summary>
                  <ul className="mt-1 space-y-0.5 font-mono">
                    {check.found.map((group) => (
                      <li key={group} className="break-all">
                        {group}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}
        </form>
      </Panel>
    </div>
  );
}

/** DNs compared without case or spaces around commas (as the server does). */
function sameDnLoose(a: string, b: string) {
  const norm = (dn: string) =>
    dn
      .toLowerCase()
      .replace(/\s*,\s*/g, ",")
      .replace(/\s*=\s*/g, "=")
      .trim();
  return norm(a) === norm(b);
}
