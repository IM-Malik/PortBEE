import { CheckCircle2, PlugZap, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { LockedNote } from "@/components/locked-note";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { getSignInSettings, saveLdapSettings, testLdapSettings } from "@/lib/directory/functions";
import type { LdapSettings, LdapTestStep } from "@/lib/directory/types";
import { FEATURES } from "@/lib/edition";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

export function SignInPanel() {
  const [saved, setSaved] = useState<LdapSettings | null>(null);
  const [unlocked, setUnlocked] = useState<boolean | null>(null);
  const [form, setForm] = useState<LdapSettings | null>(null);
  const [bindPassword, setBindPassword] = useState("");
  const [testUser, setTestUser] = useState("");
  const [testPassword, setTestPassword] = useState("");
  const [steps, setSteps] = useState<LdapTestStep[] | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | "switch" | null>(null);

  function adopt(next: LdapSettings) {
    setSaved(next);
    setForm(next);
  }

  useEffect(() => {
    void getSignInSettings()
      .then((result) => {
        setUnlocked(result.unlocked);
        adopt(result.ldap);
      })
      .catch((err: unknown) =>
        setNote({
          ok: false,
          text: friendlyError(err, "Could not load the settings."),
        }),
      );
  }, []);

  if (unlocked === false) {
    return (
      <LockedNote feature={FEATURES.ldap}>
        People can sign in with their company account (Active Directory or another LDAP directory).
        Their role comes from directory groups, and they lose access as soon as they leave the
        group.
      </LockedNote>
    );
  }
  if (!form || !saved) return note ? <p className="text-sm text-down">{note.text}</p> : null;

  const set = <K extends keyof LdapSettings>(key: K, value: LdapSettings[K]) =>
    setForm({ ...form, [key]: value });
  const current = () => {
    const { hasBindPassword: _hidden, ...rest } = form;
    return rest;
  };
  const plain = /^ldap:\/\//i.test(form.url);

  async function save() {
    setBusy("save");
    setNote(null);
    try {
      adopt(await saveLdapSettings({ data: { ...current(), bindPassword } }));
      setBindPassword("");
      setNote({ ok: true, text: "Saved." });
    } catch (err) {
      setNote({
        ok: false,
        text: friendlyError(err, "Could not save the directory settings. Try again."),
      });
    } finally {
      setBusy(null);
    }
  }

  /** The switch saves only on/off, with the settings as last saved (edits not yet saved stay in the form). */
  async function toggle(enabled: boolean) {
    if (!saved) return;
    setBusy("switch");
    setNote(null);
    try {
      const { hasBindPassword: _hidden, ...rest } = saved;
      const next = await saveLdapSettings({ data: { ...rest, enabled, bindPassword: "" } });
      setSaved(next);
      setForm((prev) => (prev ? { ...prev, enabled: next.enabled } : next));
      setNote({
        ok: true,
        text: enabled ? "Directory sign-in is on." : "Directory sign-in is off.",
      });
    } catch (err) {
      setNote({
        ok: false,
        text: friendlyError(err, "Could not switch directory sign-in on or off. Try again."),
      });
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    setSteps(null);
    try {
      setSteps(
        await testLdapSettings({ data: { ...current(), bindPassword, testUser, testPassword } }),
      );
    } catch (err) {
      setSteps([{ ok: false, text: friendlyError(err, "The test failed.") }]);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
      <Panel
        title="Directory sign-in (LDAP / Active Directory)"
        actions={
          <Switch
            checked={saved.enabled}
            onChange={(next) => void toggle(next)}
            label="Directory sign-in"
            busy={busy === "switch"}
            disabled={busy !== null}
          />
        }
      >
        <form
          className="grid gap-4 md:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <p className="text-xs leading-relaxed text-muted md:col-span-2">
            Fill in and save the settings, then switch it on (top right) to let people sign in with
            their directory account. Switching it off keeps the settings.
          </p>
          <Field
            label="Server"
            hint="ldaps://dc1.corp.local:636, or ldap://…:389 with StartTLS"
            className="md:col-span-2"
          >
            <Input
              value={form.url}
              onChange={(event) => set("url", event.target.value)}
              spellCheck={false}
              className="font-mono"
            />
          </Field>
          <label className="flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={form.startTls}
              disabled={!plain}
              onChange={(event) => set("startTls", event.target.checked)}
              className="size-4"
            />
            Use StartTLS (for ldap://)
          </label>
          <label className="flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={form.verifyCert}
              onChange={(event) => set("verifyCert", event.target.checked)}
              className="size-4"
            />
            Check the server certificate
          </label>
          {!form.verifyCert ? (
            <p className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs text-idle md:col-span-2">
              Without a certificate check, someone on the network could pretend to be the directory
              and read passwords. Use this only to test, and paste your company CA certificate below
              instead.
            </p>
          ) : null}
          <Field
            label="Company CA certificate (optional)"
            hint="PEM text, if your domain controllers use certificates from an internal CA."
            className="md:col-span-2"
          >
            <Textarea
              value={form.caCert}
              onChange={(event) => set("caCert", event.target.value)}
              rows={3}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder="-----BEGIN CERTIFICATE-----"
            />
          </Field>
          <Field label="Service account" hint="Used to look users up. A DN or user@domain.">
            <Input
              value={form.bindDn}
              onChange={(event) => set("bindDn", event.target.value)}
              spellCheck={false}
              placeholder="svc-portbee@corp.local"
            />
          </Field>
          <Field
            label="Service account password"
            hint={
              saved.hasBindPassword
                ? "Saved, leave empty to keep it."
                : "Stored encrypted on the PortBee server."
            }
          >
            <Input
              type="password"
              value={bindPassword}
              onChange={(event) => setBindPassword(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <Field label="Base DN" hint="Where users are looked for.">
            <Input
              value={form.baseDn}
              onChange={(event) => set("baseDn", event.target.value)}
              spellCheck={false}
              placeholder="DC=corp,DC=local"
              className="font-mono"
            />
          </Field>
          <Field
            label="Username attribute"
            hint="sAMAccountName for Active Directory, uid for most others."
          >
            <Input
              value={form.usernameAttribute}
              onChange={(event) => set("usernameAttribute", event.target.value)}
              spellCheck={false}
              className="font-mono"
            />
          </Field>
          <Field
            label="User filter"
            hint="{username} is replaced with what the person types."
            className="md:col-span-2"
          >
            <Input
              value={form.userFilter}
              onChange={(event) => set("userFilter", event.target.value)}
              spellCheck={false}
              className="font-mono text-[13px]"
            />
          </Field>
          <label className="flex items-center gap-2 text-sm text-fg md:col-span-2">
            <input
              type="checkbox"
              checked={form.nested}
              onChange={(event) => set("nested", event.target.checked)}
              className="size-4"
            />
            Count groups inside groups (Active Directory)
          </label>
          <div className="flex flex-wrap items-center gap-3 md:col-span-2">
            <Button type="submit" disabled={busy !== null}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
            {note ? (
              <span className={cn("text-sm", note.ok ? "text-up" : "text-down")}>{note.text}</span>
            ) : null}
          </div>
          <p className="text-xs leading-relaxed text-muted md:col-span-2">
            Which groups can sign in, and with which role, is set in Groups and roles below. People
            in none of those groups can't sign in. Local accounts, including the owner, still work
            if the directory is down.
          </p>
        </form>
      </Panel>

      <Panel title="Test">
        <div className="flex flex-col gap-3">
          <p className="text-xs leading-relaxed text-muted">
            Tries the settings as they are on the left, even before you save. Leave the user empty
            to only check the connection and the service account.
          </p>
          <Field label="Test username">
            <Input
              value={testUser}
              onChange={(event) => setTestUser(event.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field label="Test password">
            <Input
              type="password"
              value={testPassword}
              onChange={(event) => setTestPassword(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <div>
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => void test()}
            >
              <PlugZap aria-hidden="true" />
              {busy === "test" ? "Testing…" : testUser.trim() ? "Test sign-in" : "Test connection"}
            </Button>
          </div>
          {steps ? (
            <ul className="space-y-1.5 text-sm">
              {steps.map((step, index) => (
                <li
                  key={index}
                  className={cn("flex items-start gap-2", step.ok ? "text-fg" : "text-down")}
                >
                  {step.ok ? (
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-up" aria-hidden="true" />
                  ) : (
                    <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  )}
                  <span className="break-words">{step.text}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </Panel>
    </div>
  );
}
