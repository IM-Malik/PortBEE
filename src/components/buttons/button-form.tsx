import { Save, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { DevicePicker } from "@/components/device-picker";
import { Button as UiButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import { saveButton } from "@/lib/buttons/functions";
import {
  COMMAND_WAIT_STANDARD,
  COMMAND_WAITS,
  MAX_NOTE,
  type Button,
  type ButtonDevice,
  type ButtonRoleChoice,
  type ButtonsView,
} from "@/lib/buttons/types";
import { parseSwitchLine } from "@/lib/switches/parse";
import { useInventory } from "@/lib/devices/use-inventory";
import { friendlyError } from "@/lib/errors";

/** Make a new button, or change one. */
export function ButtonForm({
  editing,
  deviceLimit,
  limitName,
  rolesOn,
  roleChoices,
  onSaved,
  onClose,
}: {
  /** The button being changed; null makes a new one. */
  editing: Button | null;
  deviceLimit: number | null;
  limitName: string;
  /** Pro and Enterprise: the button can be limited to some roles. */
  rolesOn: boolean;
  roleChoices: ButtonRoleChoice[];
  onSaved: (view: ButtonsView, name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [commands, setCommands] = useState(editing?.commands.join("\n") ?? "");
  const [mode, setMode] = useState<"saved" | "ask">(editing?.login.mode ?? "ask");
  // Your login: the one everyone uses, or your own on a button where each person has theirs.
  const [username, setUsername] = useState(
    editing?.login.mode === "saved" ? editing.login.username : (editing?.myLogin ?? ""),
  );
  const [password, setPassword] = useState("");
  const [commandWait, setCommandWait] = useState<number>(
    editing?.commandWait ?? COMMAND_WAIT_STANDARD,
  );
  const [note, setNote] = useState(editing?.note ?? "");
  // Who can run it: everyone Settings → Roles allows, or only Admin and the roles ticked.
  const savedRoles = (editing?.roles ?? []).filter((id) => id !== "admin");
  const [onlySome, setOnlySome] = useState((editing?.roles?.length ?? 0) > 0);
  const [roles, setRoles] = useState<string[]>(savedRoles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The device inventory to pick from. A button's devices that are not in it go in the typed box.
  const inventory = useInventory();
  const choices = inventory.view?.devices ?? [];
  const loaded = inventory.view !== null;
  useEffect(() => {
    if (!loaded) return;
    const saved = new Set(choices.map((row) => row.ip));
    const devices = editing?.devices ?? [];
    setPicked(devices.filter((row) => saved.has(row.ip)).map((row) => row.ip));
    setTyped(
      devices
        .filter((row) => !saved.has(row.ip))
        .map((row) => [row.name, row.ip].filter(Boolean).join(" "))
        .join("\n"),
    );
    // Filled once, when the list first arrives; later changes to the list keep what was picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, loaded]);

  const typedDevices = useMemo(
    () =>
      typed
        .split(/\r?\n/)
        .map((line) => parseSwitchLine(line))
        .filter((row) => row !== null)
        .map((row) => ({ name: row.name, ip: row.ip })),
    [typed],
  );
  const devices: ButtonDevice[] = [
    ...choices
      .filter((row) => picked.includes(row.ip))
      .map((row) => ({ name: row.name, ip: row.ip })),
    ...typedDevices.filter((row) => !picked.includes(row.ip)),
  ];
  const tooMany = deviceLimit !== null && devices.length > deviceLimit;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const view = await saveButton({
        data: {
          id: editing?.id,
          name,
          devices,
          commands: commands.split(/\r?\n/),
          commandWait: commandWait === COMMAND_WAIT_STANDARD ? null : commandWait,
          note: note.trim() ? note : null,
          // Nothing ticked: Admin only.
          roles: onlySome ? (roles.length ? roles : ["admin"]) : [],
          login:
            mode === "saved"
              ? { mode, username, password }
              : { mode, mine: username.trim() ? { username, password } : null },
        },
      });
      onSaved(view, name.trim());
    } catch (err) {
      setError(friendlyError(err, "Could not save the button."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title={editing ? `Edit "${editing.name}"` : "New button"}
      actions={
        <UiButton type="button" size="sm" variant="ghost" onClick={onClose} aria-label="Close">
          <X aria-hidden="true" />
        </UiButton>
      }
      bodyClassName="p-0"
    >
      <form
        className="flex flex-col gap-5 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Name" hint="e.g. Bounce printer port">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            autoFocus={!editing}
          />
        </Field>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-fg">Devices</span>
          <span className="text-xs text-muted">
            Runs on each, in order.{" "}
            <span className={tooMany ? "font-medium text-down" : undefined}>
              {devices.length}
              {deviceLimit === null ? "" : ` of ${deviceLimit}`} selected
            </span>
            {tooMany ? ` · The ${limitName} allows up to ${deviceLimit} devices per button.` : ""}
          </span>
          {inventory.view ? (
            <div className="max-h-72 overflow-auto rounded-md border border-border px-2 py-1.5">
              <DevicePicker
                view={inventory.view}
                selected={picked}
                onChange={setPicked}
                foldKey="make-a-button"
                showVendor
              />
            </div>
          ) : null}
          <Textarea
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            rows={2}
            spellCheck={false}
            placeholder={"Other devices, one per line (name IP)\nlab-fw 192.168.50.1"}
            className="font-mono text-[13px]"
            aria-label="Other devices"
          />
        </div>

        <Field label="Commands" hint="One per line, sent as typed.">
          <Textarea
            value={commands}
            onChange={(event) => setCommands(event.target.value)}
            rows={6}
            spellCheck={false}
            placeholder={"conf t\ninterface Gi1/0/12\nshutdown\nno shutdown\nend"}
            className="font-mono text-[13px]"
          />
        </Field>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-fg">Login</span>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="radio"
              name="login"
              checked={mode === "ask"}
              onChange={() => setMode("ask")}
              className="mt-1"
            />
            <span>
              Each user's own
              <span className="block text-xs text-muted">Asked once, saved per user.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="radio"
              name="login"
              checked={mode === "saved"}
              onChange={() => setMode("saved")}
              className="mt-1"
            />
            <span>
              Shared
              <span className="block text-xs text-muted">Everyone runs it with this login.</span>
            </span>
          </label>
          <div className="grid grid-cols-2 gap-2 pl-6">
            <Field label={mode === "saved" ? "Username" : "Username (optional)"}>
              <Input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Password">
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                placeholder={
                  (mode === "saved" && editing?.login.mode === "saved") ||
                  (mode === "ask" && (editing?.myLogin || editing?.login.mode === "saved"))
                    ? "Saved"
                    : undefined
                }
              />
            </Field>
          </div>
        </div>

        <Field label="Note" hint={`Shown before running. ${note.length}/${MAX_NOTE}`}>
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            maxLength={MAX_NOTE}
            placeholder="Optional"
            className="font-sans"
          />
        </Field>

        <RunnersSection
          rolesOn={rolesOn}
          choices={roleChoices}
          savedRoles={editing ? savedRoles : []}
          wasLimited={(editing?.roles?.length ?? 0) > 0}
          onlySome={onlySome}
          onOnlySome={setOnlySome}
          roles={roles}
          onRoles={setRoles}
        />

        <AdvancedSection
          summary={`Command timeout: ${waitText(commandWait)}`}
          defaultOpen={Boolean(editing?.commandWait)}
          locked="Command timeout, for slow commands."
        >
          <Field label="Command timeout" hint="Longer for slow commands.">
            <select
              value={commandWait}
              onChange={(event) => setCommandWait(Number(event.target.value))}
              className="h-9 w-full max-w-60 rounded-md border border-field bg-surface px-2 text-sm text-fg"
            >
              {COMMAND_WAITS.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {waitText(seconds)}
                  {seconds === COMMAND_WAIT_STANDARD ? " (standard)" : ""}
                </option>
              ))}
            </select>
          </Field>
        </AdvancedSection>

        {error ? (
          <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <UiButton type="submit" disabled={busy || tooMany}>
            <Save aria-hidden="true" />
            {busy ? "Saving…" : editing ? "Save changes" : "Create button"}
          </UiButton>
          <UiButton type="button" variant="secondary" onClick={onClose}>
            Cancel
          </UiButton>
        </div>
      </form>
    </Panel>
  );
}

/**
 * "Who can run": everyone whose role can press buttons (Settings → Roles), or only Admin and
 * the roles selected. Settings → Roles stays in charge: a role that can't press buttons there can't be
 * ticked here. Without Pro or Enterprise, roles already on a button can be taken off but none added.
 */
function RunnersSection({
  rolesOn,
  choices,
  savedRoles,
  wasLimited,
  onlySome,
  onOnlySome,
  roles,
  onRoles,
}: {
  rolesOn: boolean;
  choices: ButtonRoleChoice[];
  savedRoles: string[];
  wasLimited: boolean;
  onlySome: boolean;
  onOnlySome: (next: boolean) => void;
  roles: string[];
  onRoles: (next: string[]) => void;
}) {
  if (!rolesOn && !wasLimited) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-fg">Who can run</span>
        <span className="text-xs text-muted">
          Everyone. Selecting roles needs Pro or Enterprise.
        </span>
      </div>
    );
  }
  const toggle = (id: string, on: boolean) =>
    onRoles(on ? [...roles, id] : roles.filter((item) => item !== id));
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium text-fg">Who can run</span>
      <label className="flex items-start gap-2 text-sm text-fg">
        <input
          type="radio"
          name="runners"
          checked={!onlySome}
          onChange={() => onOnlySome(false)}
          className="mt-1"
        />
        <span>
          Everyone
          <span className="block text-xs text-muted">Per Settings → Roles</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm text-fg">
        <input
          type="radio"
          name="runners"
          checked={onlySome}
          onChange={() => onOnlySome(true)}
          disabled={!rolesOn && !wasLimited}
          className="mt-1"
        />
        <span>Selected roles</span>
      </label>
      {onlySome ? (
        <div className="flex flex-col gap-1.5 pl-6">
          <label className="flex items-center gap-2 text-sm text-muted">
            <input type="checkbox" checked disabled className="size-4" />
            Admin <span className="text-xs">(always)</span>
          </label>
          {choices.map((choice) => {
            const ticked = roles.includes(choice.id);
            // Without a Pro or Enterprise license, roles can only be taken off.
            const addable = rolesOn || savedRoles.includes(choice.id);
            const disabled = !ticked && (!choice.canUse || !addable);
            return (
              <label
                key={choice.id}
                className={`flex items-center gap-2 text-sm ${disabled ? "text-faint" : "text-fg"}`}
              >
                <input
                  type="checkbox"
                  checked={ticked}
                  disabled={disabled}
                  onChange={(event) => toggle(choice.id, event.target.checked)}
                  className="size-4"
                />
                {choice.name}
                {!choice.canUse ? (
                  <span className="text-xs text-muted">(no button access in Settings → Roles)</span>
                ) : null}
              </label>
            );
          })}
          {!rolesOn ? (
            <span className="text-xs text-muted">
              Adding roles needs Pro or Enterprise. Removing still works.
            </span>
          ) : roles.length === 0 ? (
            <span className="text-xs text-muted">None selected: Admin only.</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** "30 seconds", "2 minutes". */
function waitText(seconds: number): string {
  return seconds < 60
    ? `${seconds} seconds`
    : seconds === 60
      ? "1 minute"
      : `${seconds / 60} minutes`;
}
