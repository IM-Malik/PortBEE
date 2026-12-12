import { CheckCircle2, PlugZap, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { LockedNote } from "@/components/locked-note";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Switch } from "@/components/ui/switch";
import { FEATURES } from "@/lib/edition";
import { getSsoSettings, saveSsoSettings, testSsoSettings } from "@/lib/sso/functions";
import { getGroupRoles } from "@/lib/users/group-functions";
import { redirectUrl, type SsoSettings } from "@/lib/sso/types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

export function SsoPanel() {
  const [saved, setSaved] = useState<SsoSettings | null>(null);
  const [unlocked, setUnlocked] = useState<boolean | null>(null);
  const [form, setForm] = useState<SsoSettings | null>(null);
  const [roles, setRoles] = useState<{ id: string; name: string }[]>([
    { id: "admin", name: "Admin" },
    { id: "viewer", name: "Read-only" },
  ]);
  const [secret, setSecret] = useState("");
  const [steps, setSteps] = useState<{ ok: boolean; text: string }[] | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | "switch" | null>(null);
  const [help, setHelp] = useState<"entra" | "okta" | null>(null);

  function adopt(next: SsoSettings) {
    setSaved(next);
    // Suggest this page's own address the first time, but only an https one: SSO can't use http.
    setForm({
      ...next,
      baseUrl:
        next.baseUrl || (window.location.protocol === "https:" ? window.location.origin : ""),
    });
  }

  useEffect(() => {
    void getSsoSettings()
      .then((result) => {
        setUnlocked(result.unlocked);
        adopt(result.sso);
      })
      .then(() => getGroupRoles())
      .then((groups) => setRoles(groups.roles))
      .catch((err: unknown) =>
        setNote({
          ok: false,
          text: friendlyError(err, "Could not load the settings."),
        }),
      );
  }, []);

  if (unlocked === false) {
    return (
      <LockedNote feature={FEATURES.sso}>
        People can sign in with Microsoft Entra ID, Okta or another OpenID Connect provider, with
        their role taken from groups.
      </LockedNote>
    );
  }
  if (!form || !saved) return note ? <p className="text-sm text-down">{note.text}</p> : null;

  const set = <K extends keyof SsoSettings>(key: K, value: SsoSettings[K]) =>
    setForm({ ...form, [key]: value });
  const current = () => {
    const { hasClientSecret: _hidden, ...rest } = form;
    return rest;
  };
  const redirect = form.baseUrl ? redirectUrl(form.baseUrl) : null;
  const onHttp = typeof window !== "undefined" && window.location.protocol !== "https:";

  async function save() {
    setBusy("save");
    setNote(null);
    try {
      adopt(await saveSsoSettings({ data: { ...current(), clientSecret: secret } }));
      setSecret("");
      setNote({ ok: true, text: "Saved." });
    } catch (err) {
      setNote({
        ok: false,
        text: friendlyError(err, "Could not save the SSO settings. Try again."),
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
      const { hasClientSecret: _hidden, ...rest } = saved;
      const next = await saveSsoSettings({ data: { ...rest, enabled, clientSecret: "" } });
      setSaved(next);
      setForm((prev) => (prev ? { ...prev, enabled: next.enabled } : next));
      setNote({ ok: true, text: enabled ? "Single sign-on is on." : "Single sign-on is off." });
    } catch (err) {
      setNote({
        ok: false,
        text: friendlyError(err, "Could not switch SSO on or off. Try again."),
      });
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    setSteps(null);
    try {
      setSteps(await testSsoSettings({ data: { ...current(), clientSecret: secret } }));
    } catch (err) {
      setSteps([{ ok: false, text: friendlyError(err, "The test failed.") }]);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
      <Panel
        title="Single sign-on (Microsoft Entra ID, Okta, OpenID Connect)"
        actions={
          <Switch
            checked={saved.enabled}
            onChange={(next) => void toggle(next)}
            label="Single sign-on"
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
            Fill in and save the settings, then switch it on (top right) to show a "Sign in with{" "}
            {form.label || "…"}" button on the sign-in page. Switching it off keeps the settings.
          </p>
          <Field label="Button name" hint={`The button reads "Sign in with ${form.label || "…"}".`}>
            <Input value={form.label} onChange={(event) => set("label", event.target.value)} />
          </Field>
          <Field
            label="PortBee address"
            hint={
              onHttp && !form.baseUrl
                ? "Single sign-on needs HTTPS. Set it up first in Settings → HTTPS, then open PortBee with https://."
                : "As people open it, starting with https://."
            }
          >
            <Input
              value={form.baseUrl}
              onChange={(event) => set("baseUrl", event.target.value)}
              spellCheck={false}
              className="font-mono"
              placeholder="https://portbee.example.com"
            />
          </Field>
          <div className="md:col-span-2">
            <p className="mb-1.5 text-[13px] font-medium text-fg">Redirect address</p>
            <div className="flex items-center gap-2 rounded-md border border-border bg-raised/60 px-3 py-2">
              <span className="min-w-0 flex-1 break-all font-mono text-[13px] text-fg">
                {redirect ?? "Fill in the PortBee address first."}
              </span>
              {redirect ? <CopyButton value={redirect} label="Copy redirect address" /> : null}
            </div>
            <p className="mt-1.5 text-xs text-muted">
              Register this exact address with the provider (Entra: "Redirect URI", type Web).
            </p>
          </div>
          <Field
            label="Issuer"
            hint="Entra: https://login.microsoftonline.com/<tenant-id>/v2.0 · Okta: https://<org>.okta.com/oauth2/default"
            className="md:col-span-2"
          >
            <Input
              value={form.issuer}
              onChange={(event) => set("issuer", event.target.value)}
              spellCheck={false}
              className="font-mono text-[13px]"
            />
          </Field>
          <Field label="Client ID" hint="Entra: Application (client) ID.">
            <Input
              value={form.clientId}
              onChange={(event) => set("clientId", event.target.value)}
              spellCheck={false}
              className="font-mono text-[13px]"
            />
          </Field>
          <Field
            label="Client secret"
            hint={
              saved.hasClientSecret
                ? "Saved, leave empty to keep it."
                : "Stored encrypted on the PortBee server."
            }
          >
            <Input
              type="password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <Field label="Username claim" hint="preferred_username (Entra), email or sub.">
            <Input
              value={form.usernameClaim}
              onChange={(event) => set("usernameClaim", event.target.value)}
              spellCheck={false}
              className="font-mono"
            />
          </Field>
          <Field label="Groups claim" hint="Usually groups.">
            <Input
              value={form.groupsClaim}
              onChange={(event) => set("groupsClaim", event.target.value)}
              spellCheck={false}
              className="font-mono"
            />
          </Field>
          <Field label="Scopes" className="md:col-span-2">
            <Input
              value={form.scopes}
              onChange={(event) => set("scopes", event.target.value)}
              spellCheck={false}
              className="font-mono text-[13px]"
            />
          </Field>
          <div className="flex flex-col gap-2 rounded-md border border-border bg-raised/50 px-3 py-2.5 md:col-span-2">
            <label className="flex items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={form.allowEveryone}
                onChange={(event) => set("allowEveryone", event.target.checked)}
                className="mt-0.5 size-4 accent-accent"
              />
              <span>
                Let everyone from the provider sign in, not only the groups in Groups and roles
                <span className="block text-xs leading-relaxed text-muted">
                  With Entra: everyone in the tenant the issuer names (the issuer must have your
                  tenant ID). Members of those groups still get their group's role.
                </span>
              </span>
            </label>
            {form.allowEveryone ? (
              <label className="flex flex-wrap items-center gap-2 pl-6 text-sm text-fg">
                Everyone else signs in as
                <select
                  value={form.everyoneRole}
                  onChange={(event) => set("everyoneRole", event.target.value)}
                  className="h-8 rounded-md border border-field bg-surface px-2 text-sm text-fg"
                >
                  {roles.some((role) => role.id === form.everyoneRole) ? null : (
                    <option value={form.everyoneRole}>Removed role</option>
                  )}
                  {roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.id === "admin"
                        ? "Admin (everything except the owner's settings)"
                        : role.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {form.allowEveryone && form.everyoneRole === "admin" ? (
              <p className="pl-6 text-xs text-idle">
                Every account in your tenant would be a PortBee admin. Fine for a test; use groups
                for real use.
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-3 md:col-span-2">
            <Button type="submit" disabled={busy !== null}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null || !form.issuer}
              onClick={() => void test()}
            >
              <PlugZap aria-hidden="true" />
              {busy === "test" ? "Checking…" : "Test connection"}
            </Button>
            {note ? (
              <span className={cn("text-sm", note.ok ? "text-up" : "text-down")}>{note.text}</span>
            ) : null}
          </div>
          {steps ? (
            <ul className="space-y-1.5 text-sm md:col-span-2">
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
                  <span className="break-all">{step.text}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="text-xs leading-relaxed text-muted md:col-span-2">
            Local accounts, including the owner, keep working with their password. A sign-in lasts
            up to 12 hours; roles are read from groups each time someone signs in.
          </p>
        </form>
      </Panel>

      <Panel title="How to set it up">
        <div className="flex flex-col gap-2 text-sm">
          <div className="flex gap-1">
            <Button
              type="button"
              size="sm"
              variant={help === "entra" ? "secondary" : "ghost"}
              onClick={() => setHelp(help === "entra" ? null : "entra")}
            >
              Microsoft Entra ID
            </Button>
            <Button
              type="button"
              size="sm"
              variant={help === "okta" ? "secondary" : "ghost"}
              onClick={() => setHelp(help === "okta" ? null : "okta")}
            >
              Okta
            </Button>
          </div>
          {help === "entra" ? (
            <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-muted">
              <li>
                Entra admin center → App registrations → New registration. Redirect URI: type Web,
                the redirect address on the left.
              </li>
              <li>
                Copy the Application (client) ID and Directory (tenant) ID. Issuer:
                https://login.microsoftonline.com/&lt;tenant-id&gt;/v2.0
              </li>
              <li>Certificates &amp; secrets → New client secret. Paste its Value here.</li>
              <li>
                Token configuration → Add groups claim → Security groups (ID token). Values sent are
                group Object IDs.
              </li>
              <li>
                Add each group's Object ID in Groups and roles below, with its name, and pick its
                role. Optional: Enterprise app → "Assignment required" and assign only those groups.
              </li>
            </ol>
          ) : null}
          {help === "okta" ? (
            <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-muted">
              <li>
                Applications → Create App Integration → OIDC, Web Application. Sign-in redirect URI:
                the redirect address on the left.
              </li>
              <li>Copy the Client ID and Client secret here.</li>
              <li>
                Security → API → Authorization Servers → default → Claims → Add Claim: name groups,
                ID Token, value type Groups, filter e.g. starts with "portbee".
              </li>
              <li>
                Issuer: https://&lt;your-org&gt;.okta.com/oauth2/default. Username claim:
                preferred_username or email.
              </li>
              <li>
                Add the group names in Groups and roles below and pick each one's role, and assign
                those groups to the app.
              </li>
            </ol>
          ) : null}
          {help === null ? (
            <p className="text-xs text-muted">Pick your provider for step-by-step notes.</p>
          ) : null}
        </div>
      </Panel>
    </div>
  );
}
