import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { BrandIcon, BrandWordmark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { ssoFinish } from "@/lib/gate/functions";
import { announcePopupSignIn, isPopupSignIn } from "@/lib/gate/popup";
import { takeReturn } from "@/lib/nav/return";
import type { SsoTestReport } from "@/lib/sso/types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

/** Where the sign-in provider sends people back. Checks the answer, then opens PortBee. */
export const Route = createFileRoute("/sso/callback")({ component: SsoCallback });

function SsoCallback() {
  const [error, setError] = useState<string | null>(null);
  // Signed in, in the window a page opened for it, but the window couldn't close itself.
  const [closeMe, setCloseMe] = useState(false);
  // Test SSO sign-in: what the provider sent. Nobody was signed in.
  const [report, setReport] = useState<SsoTestReport | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const popup = isPopupSignIn();
    void ssoFinish({ data: { url: window.location.href } })
      .then((done) => {
        if ("test" in done) {
          setReport(done.test);
          return;
        }
        if (!popup) {
          window.location.replace(takeReturn());
          return;
        }
        // The page that opened this window carries on by itself; this window's job is done.
        announcePopupSignIn();
        window.close();
        window.setTimeout(() => setCloseMe(true), 300);
      })
      .catch((err: unknown) => setError(friendlyError(err, "Sign-in failed.")));
  }, []);

  if (report) return <TestReport report={report} />;

  if (closeMe) {
    return (
      <div className="flex min-h-dvh items-center justify-center px-4">
        <div className="w-full max-w-sm">
          <Panel title="Signed in">
            <p className="text-sm text-muted">
              You can close this window and go back to PortBee: it carries on where you were.
            </p>
          </Panel>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col items-center gap-3">
          <BrandIcon className="h-20 w-auto" />
          <BrandWordmark className="h-[28px]" />
        </div>
        <Panel title={error ? "Could not sign in" : "Signing in…"}>
          {error ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-down">{error}</p>
              <p className="text-xs leading-relaxed text-muted">
                Signed in to the wrong account? Sign out of your company account (Microsoft, Google
                or your provider) in this browser, then try again.
              </p>
              <Button type="button" onClick={() => window.location.replace("/")}>
                Back to sign-in
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted">Checking your sign-in with the provider.</p>
          )}
        </Panel>
      </div>
    </div>
  );
}

/** Test SSO sign-in: what the provider sent about this account, and the role it would get. */
function TestReport({ report }: { report: SsoTestReport }) {
  const listed = report.groups.filter((group) => group.listed).length;
  return (
    <div className="flex min-h-dvh justify-center px-4 py-10">
      <div className="flex w-full max-w-2xl flex-col gap-4">
        <Panel title="Test SSO sign-in">
          <div className="flex flex-col gap-4 text-sm">
            <p className="text-xs text-muted">
              Nobody was signed in to PortBee by this test. You can close this window.
            </p>
            <div
              className={cn(
                "rounded-md border px-3 py-2",
                report.ok ? "border-up/30 bg-up/10 text-up" : "border-down/30 bg-down/10 text-down",
              )}
              role="status"
            >
              <p className="font-medium">
                {report.ok
                  ? `${report.username} would sign in as ${report.roleName}.`
                  : `${report.username ?? "This account"} would be refused.`}
              </p>
              <p className="text-xs">{report.ok ? report.decided : report.message}</p>
            </div>
            {report.hints.map((hint) => (
              <p
                key={hint}
                className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle"
              >
                {hint}
              </p>
            ))}
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
              <dt className="text-muted">Username</dt>
              <dd className="break-all font-mono text-fg">{report.username ?? "not sent"}</dd>
              {report.tenant ? (
                <>
                  <dt className="text-muted">Tenant ID</dt>
                  <dd className="break-all font-mono text-fg">{report.tenant}</dd>
                </>
              ) : null}
              <dt className="text-muted">Groups (&quot;{report.groupsClaim}&quot;)</dt>
              <dd className="text-fg">
                {report.groups.length ? (
                  <span>
                    {report.groups.length} sent, {listed} in Groups and roles
                  </span>
                ) : report.tooManyGroups ? (
                  "too many to send"
                ) : (
                  "none sent"
                )}
              </dd>
              {report.roles.length ? (
                <>
                  <dt className="text-muted">App roles (&quot;roles&quot;)</dt>
                  <dd className="break-all font-mono text-fg">{report.roles.join(", ")}</dd>
                </>
              ) : null}
              <dt className="text-muted">Claims in the token</dt>
              <dd className="break-words font-mono text-faint">{report.claimNames.join(", ")}</dd>
            </dl>
            {report.groups.length ? (
              <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-md border border-border p-2 text-xs">
                {report.groups.map((group) => (
                  <li key={group.id} className="flex flex-wrap items-center gap-x-2">
                    <span className="break-all font-mono text-fg">{group.id}</span>
                    {group.listed ? (
                      <span className="text-up">
                        in Groups and roles{group.label ? `: ${group.label}` : ""}
                      </span>
                    ) : (
                      <span className="text-faint">not listed</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
            <div>
              <Button type="button" variant="secondary" onClick={() => window.close()}>
                Close
              </Button>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
