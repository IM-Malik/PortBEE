import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeft, Download } from "lucide-react";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppNav } from "@/components/app-nav";
import { LoginPage, SignInAgain } from "@/components/login-page";
import { SetupPage } from "@/components/setup-page";
import { BackupsPanel } from "@/components/backups-panel";
import { ButtonsPanel } from "@/components/buttons-panel";
import { DevicesPanel } from "@/components/devices-panel";
import { CalcPanel } from "@/components/calc-panel";
import { FavoritesPanel } from "@/components/favorites-panel";
import { IpamPanel } from "@/components/ipam-panel";
import { LicenseNotice } from "@/components/license-panel";
import { RenewalsNotice } from "@/components/renewals-notice";
import { SettingsPage } from "@/components/settings-page";
import { MacFindPanel } from "@/components/macfind-panel";
import { MacPanel } from "@/components/mac-panel";
import { PortsecPanel } from "@/components/portsec-panel";
import { RenewalsPanel } from "@/components/renewals-panel";
import { PingPanel } from "@/components/ping-panel";
import { ProfileMenu } from "@/components/profile-menu";
import { TOOLS, type ToolTab } from "@/components/tools";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { Status, Tally } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { applyThemeFrom } from "@/lib/appearance/apply";
import { NavContext, type Nav } from "@/lib/nav/context";
import {
  type AppSearch,
  DEFAULT_TOOL,
  paramsOf,
  type Params,
  placeOf,
  searchFor,
  type SettingsSection,
  validateSearch,
} from "@/lib/nav/search";
import { gateLogout, gateMe, gateSetupState } from "@/lib/gate/functions";
import { MeProvider } from "@/lib/users/me";
import {
  ADMIN_PERMISSIONS,
  allows,
  areaOf,
  type AreaId,
  type Permissions,
} from "@/lib/users/permissions";
import type { Role } from "@/lib/users/types";
import { probeHosts } from "@/lib/probe/functions";
import { downloadExcel } from "@/lib/probe/excel";
import { parseHostList } from "@/lib/probe/parse";
import { MAX_HOSTS_PER_SCAN, type ProbeRow } from "@/lib/probe/types";
import { SubnetPanel } from "@/routes/subnet";

const CHUNK = 6;

/**
 * Calls `onSignedOut` when a request to the PortBee server is turned away because the sign-in has
 * ended, so the sign-in box opens straight away. Returns a function that undoes it.
 */
function watchForSignedOut(onSignedOut: () => void): () => void {
  const original = window.fetch;
  const watched: typeof window.fetch = async (...args) => {
    const response = await original(...args);
    const url =
      typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
    // Errors come back as a small body (often with status 200), so only small answers are looked at.
    const size = Number(response.headers.get("content-length") ?? "0");
    if (url.includes("_serverFn") && size < 2048) {
      void response
        .clone()
        .text()
        .then((body) => {
          if (body.includes("Sign in first.")) onSignedOut();
        })
        .catch(() => undefined);
    }
    return response;
  };
  window.fetch = watched;
  return () => {
    if (window.fetch === watched) window.fetch = original;
  };
}
// Where the user is lives in the address (?tool=ipam&settings=audit), so Back, reloads and links work.
export const Route = createFileRoute("/")({ component: Home, validateSearch });

function renderTool(id: ToolTab): ReactNode {
  switch (id) {
    case "devices":
      return <DevicesPanel />;
    case "hosts":
      return <HostsPanel />;
    case "subnet":
      return <SubnetPanel />;
    case "mac":
      return <MacPanel />;
    case "find":
      return <MacFindPanel />;
    case "portsec":
      return <PortsecPanel />;
    case "favorites":
      return <FavoritesPanel />;
    case "ipam":
      return <IpamPanel />;
    case "ping":
      return <PingPanel />;
    case "calc":
      return <CalcPanel />;
    case "backups":
      return <BackupsPanel />;
    case "renewals":
      return <RenewalsPanel />;
    case "buttons":
      return <ButtonsPanel />;
  }
}

function Home() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  // The sign-in ended while the page was open: a sign-in box opens over it, and nothing is lost.
  const [expired, setExpired] = useState(false);
  const userRef = useRef(user);
  userRef.current = user;
  const [role, setRole] = useState<Role>("admin");
  const [roleName, setRoleName] = useState("Admin");
  const [permissions, setPermissions] = useState<Permissions>(ADMIN_PERMISSIONS);
  const [source, setSource] = useState<"local" | "directory" | "sso">("local");
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const tab: ToolTab = search.tool ?? DEFAULT_TOOL;
  // Settings opens over the tools (from the profile menu at the top right). The tools stay mounted underneath.
  const settings: SettingsSection | null = search.settings ?? null;
  // A tool is mounted the first time it is opened and then kept, so results
  // and half-typed input survive switching to another tool and back.
  const [opened, setOpened] = useState<ToolTab[]>([tab]);
  // What was open inside each place (a tab, an item), so coming back to it finds it as it was left.
  const [memory, setMemory] = useState<Record<string, Params>>({});
  // The shown tool, which can differ from the address when the role may not open the one asked for.
  const toolIdRef = useRef<ToolTab>(tab);

  /** The address of a tool, with what was last open in it. */
  function addressOf(next: ToolTab): AppSearch {
    return searchFor(next, null, memory[next]);
  }
  /** The address of a Settings section (over the tool in use), with what was last open in it. */
  function sectionAddressOf(section: SettingsSection): AppSearch {
    return searchFor(toolIdRef.current, section, memory[`settings:${section}`]);
  }
  /** Each move is a step in the browser's history, so Back returns to where you were. */
  function choose(next: ToolTab, replace = false) {
    void navigate({ search: addressOf(next), replace });
  }
  function openSettings(section: SettingsSection, replace = false) {
    void navigate({ search: sectionAddressOf(section), replace });
  }
  function closeSettings() {
    void navigate({ search: addressOf(toolIdRef.current) });
  }

  useEffect(() => {
    let alive = true;
    const check = (first: boolean) => {
      const askedAt = Date.now();
      void gateMe()
        .then((result) => {
          if (!alive) return;
          const was = userRef.current;
          if (!first && was && !result.username) {
            setExpired(true);
            return;
          }
          // Someone else signed in (in the box, or another tab): start clean, so nobody sees the
          // previous person's unsaved work.
          if (!first && was && result.username && result.username !== was) {
            window.location.reload();
            return;
          }
          setExpired(false);
          setUser(result.username);
          if (result.role) setRole(result.role);
          if (result.roleName) setRoleName(result.roleName);
          if (result.permissions) setPermissions(result.permissions);
          if (result.source) setSource(result.source);
          // The saved look on opening the page; the checks after that are only about the sign-in,
          // so a look picked on this page is never switched back by one of them.
          if (first) applyThemeFrom(result.theme, askedAt);
        })
        .catch(() => {
          // A failed first check shows the sign-in page. Later, a network blip must not log anyone out.
          if (alive && first) setUser(null);
        });
    };
    check(true);
    // A sign-in can end while this page stays open (12 hours pass, or the server restarts with a
    // different secret). Check again now and then so the sign-in page comes back instead of every
    // tool answering "Sign in first."
    const recheck = () => {
      if (document.visibilityState === "visible") check(false);
    };
    const timer = window.setInterval(recheck, 60_000);
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    // A tool's request answered "Sign in first.": check now rather than at the next minute.
    const restore = watchForSignedOut(() => check(false));
    return () => {
      alive = false;
      restore();
      window.clearInterval(timer);
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);

  useEffect(() => {
    const openMac = () => choose("mac");
    // "Manage devices" in a tool opens the Devices page.
    const openDevices = () => choose("devices");
    window.addEventListener("portbee:open-mac", openMac);
    window.addEventListener("portbee:open-devices", openDevices);
    return () => {
      window.removeEventListener("portbee:open-mac", openMac);
      window.removeEventListener("portbee:open-devices", openDevices);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- choose only uses navigate, which stays the same
  }, []);

  // The role can change (an admin edits it, or the license changes), so read it again on sign-in,
  // along with the look this person saved.
  useEffect(() => {
    if (!user || expired) return;
    const askedAt = Date.now();
    void gateMe()
      .then((result) => {
        applyThemeFrom(result.theme, askedAt);
        if (result.role) setRole(result.role);
        if (result.roleName) setRoleName(result.roleName);
        if (result.permissions) setPermissions(result.permissions);
      })
      .catch(() => undefined);
  }, [user, expired]);

  // On a fresh install (no account yet) the setup page replaces the sign-in page.
  const [setupNeeded, setSetupNeeded] = useState<boolean | undefined>(undefined);
  const [sso, setSso] = useState<{ label: string } | null>(null);
  const [directory, setDirectory] = useState(false);
  useEffect(() => {
    if (user !== null && !expired) return;
    void gateSetupState()
      .then((result) => {
        setSetupNeeded(result.needed);
        setSso(result.sso);
        setDirectory(result.directory);
      })
      .catch(() => setSetupNeeded(false));
  }, [user, expired]);

  // Tabs the role gives no access to are hidden. Every tool tab is an area with the same id.
  const tools = TOOLS.filter((item) => allows(permissions, item.id as AreaId, "view"));
  const tool = tools.find((item) => item.id === tab) ?? tools[0] ?? null;
  // The tool in the address was taken away (or was never allowed): show, and use, the first one that is.
  useEffect(() => {
    if (tool && tool.id !== tab) choose(tool.id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool?.id, tab]);
  // Opening a tool, by the menu, Back or a link, mounts it once and keeps it.
  const toolId = tool?.id;
  useEffect(() => {
    if (toolId) setOpened((prev) => (prev.includes(toolId) ? prev : [...prev, toolId]));
  }, [toolId]);
  toolIdRef.current = toolId ?? tab;

  // What is open inside the place on screen comes from the address; every other tool keeps what it had.
  const place = placeOf(toolId ?? tab, settings);
  const urlParams = paramsOf(search);
  const urlKey = JSON.stringify(urlParams);
  useEffect(() => {
    setMemory((prev) =>
      JSON.stringify(prev[place] ?? {}) === urlKey
        ? prev
        : { ...prev, [place]: JSON.parse(urlKey) as Params },
    );
  }, [place, urlKey]);
  // The latest address, for changes made after something slow (so none is based on an old one).
  // Set while rendering, not in an effect: a tool's own effects run before the page's, and when a tool
  // opens and asks for a change at once, this has to already be the address it opened on.
  const latest = useRef({ place, toolId: toolId ?? tab, settings, params: urlParams });
  latest.current = { place, toolId: toolId ?? tab, settings, params: urlParams };
  const update = useCallback<Nav["update"]>(
    (target, patch, replace = false) => {
      const now = latest.current;
      const merged = Object.fromEntries(
        Object.entries({ ...(target === now.place ? now.params : {}), ...patch }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      if (target !== now.place) {
        // Not on screen: only remember it, so the address isn't taken over by a tool in the background.
        setMemory((prev) => ({
          ...prev,
          [target]: Object.fromEntries(
            Object.entries({ ...prev[target], ...patch }).filter(
              (entry): entry is [string, string] => entry[1] !== undefined,
            ),
          ),
        }));
        return;
      }
      latest.current = { ...now, params: merged };
      void navigate({ search: searchFor(now.toolId, now.settings, merged), replace });
    },
    [navigate],
  );
  const nav = useMemo<Nav>(
    () => ({
      params: (target) =>
        target === place ? (JSON.parse(urlKey) as Params) : (memory[target] ?? {}),
      update,
    }),
    [place, urlKey, memory, update],
  );

  // The page title says where you are, so the browser's history and tabs are easy to read.
  useEffect(() => {
    document.title = `${settings ? "Settings" : (tool?.title ?? "PortBee")} · PortBee`;
  }, [settings, tool?.title]);

  if (user === undefined) return <div className="min-h-dvh" />;
  if (!user) {
    if (setupNeeded === undefined) return <div className="min-h-dvh" />;
    if (setupNeeded)
      return (
        <SetupPage
          onDone={(name) => {
            setSetupNeeded(false);
            setUser(name);
          }}
        />
      );
    return <LoginPage onDone={setUser} sso={sso} directory={directory} />;
  }

  async function logout() {
    await gateLogout();
    setUser(null);
  }

  return (
    <MeProvider value={{ username: user, role, roleName, permissions }}>
      <NavContext.Provider value={nav}>
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-fg focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
        >
          Skip to content
        </a>
        <div className="min-h-dvh md:flex">
          <AppNav
            tools={tools}
            current={settings ? null : (tool?.id ?? null)}
            addressOf={addressOf}
          />
          <main
            id="main"
            tabIndex={-1}
            className={cn(
              "min-w-0 flex-1 outline-none px-4 py-6 md:py-9",
              !settings && tool?.wide ? "md:px-6" : "md:px-10",
            )}
          >
            <div className={cn("mx-auto", !settings && tool?.wide ? "max-w-[96rem]" : "max-w-6xl")}>
              {settings !== "license" ? (
                <LicenseNotice onOpen={() => openSettings("license")} />
              ) : null}
              <RenewalsNotice onOpen={() => choose("renewals")} />
              <header className="mb-6 flex items-start gap-4">
                <div className="min-w-0 flex-1">
                  {settings ? (
                    <button
                      type="button"
                      onClick={closeSettings}
                      className="mb-1 inline-flex items-center gap-1 text-xs text-muted hover:text-fg"
                    >
                      <ArrowLeft className="size-3.5" aria-hidden="true" />
                      Back to {tool?.title ?? "PortBee"}
                    </button>
                  ) : null}
                  <h1 className="pn-page-title text-xl font-semibold tracking-tight text-fg">
                    {settings ? "Settings" : (tool?.title ?? "PortBee")}
                  </h1>
                  {settings ? null : (
                    <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">
                      {tool?.description ??
                        "Your role doesn't give access to any tool yet. Ask an admin to change it."}
                    </p>
                  )}
                  {!settings && tool ? (
                    <ReadOnlyLine
                      area={tool.id as AreaId}
                      title={tool.title}
                      permissions={permissions}
                    />
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <ProfileMenu
                    username={user}
                    role={role}
                    roleName={roleName}
                    source={source}
                    onSettings={() => openSettings(settings ?? "users")}
                    onLicense={() => openSettings("license")}
                    onLogout={() => void logout()}
                  />
                </div>
              </header>
              {settings ? (
                <SettingsPage
                  section={settings}
                  onSection={openSettings}
                  addressOf={sectionAddressOf}
                />
              ) : null}
              {opened
                .filter((id) => tools.some((item) => item.id === id))
                .map((id) => (
                  <div key={id} id={`panel-${id}`} hidden={settings !== null || id !== tool?.id}>
                    <Boundary>{renderTool(id)}</Boundary>
                  </div>
                ))}
            </div>
          </main>
        </div>
        {expired && user ? (
          <SignInAgain
            username={user}
            sso={sso}
            directory={directory}
            onDone={(name) => {
              if (name !== user) {
                window.location.reload();
                return;
              }
              setExpired(false);
            }}
            onSignOut={() => {
              setExpired(false);
              void logout();
            }}
          />
        ) : null}
      </NavContext.Provider>
    </MeProvider>
  );
}

class Boundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  render() {
    if (this.state.error) {
      // A tool crashed: say so plainly, with what to do, and keep the details for whoever looks into it.
      return (
        <div
          className="rounded-md border border-down/30 bg-down/10 px-4 py-3 text-sm text-down"
          role="alert"
        >
          <p className="font-medium">This tool ran into a problem and stopped.</p>
          <p className="mt-1">
            Reload the page to try again. Other tools still work. If it keeps happening, tell your
            PortBee admin.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => window.location.reload()}
            >
              Reload the page
            </Button>
            <details className="text-xs text-muted">
              <summary>Details</summary>
              <p className="mt-1 break-all font-mono">{this.state.error}</p>
            </details>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function HostsPanel() {
  const [hostsText, setHostsText] = useState("");
  const [rows, setRows] = useState<ProbeRow[]>([]);
  const [scanning, setScanning] = useState(false);
  const generation = useRef(0);
  const abort = useRef<AbortController | null>(null);

  const queued = parseHostList(hostsText).length;
  const complete =
    rows.length > 0 && !scanning && rows.every((row) => row.job === "done" || row.job === "error");

  /** Stops the scan: hosts not finished are marked Cancelled and the request in flight is dropped. */
  function cancel() {
    generation.current++;
    abort.current?.abort();
    abort.current = null;
    setRows((prev) =>
      prev.map((row) =>
        row.job === "queued" || row.job === "scanning" ? { ...row, job: "cancelled" } : row,
      ),
    );
    setScanning(false);
  }

  async function scan() {
    const parsed = parseHostList(hostsText).slice(0, MAX_HOSTS_PER_SCAN);
    if (parsed.length === 0) {
      setRows([]);
      return;
    }

    const gen = ++generation.current;
    const initial: ProbeRow[] = parsed.map((item, index) => ({
      id: `${item.hostname}:${item.port ?? ""}:${index}`,
      input: item.port ? `${item.hostname}:${item.port}` : item.hostname,
      job: "queued",
      result: null,
    }));

    setRows(initial);
    setScanning(true);

    for (let offset = 0; offset < initial.length; offset += CHUNK) {
      if (generation.current !== gen) return;
      const slice = initial.slice(offset, offset + CHUNK);
      const ids = new Set(slice.map((row) => row.id));
      setRows((prev) => prev.map((row) => (ids.has(row.id) ? { ...row, job: "scanning" } : row)));

      const controller = new AbortController();
      abort.current = controller;
      try {
        const results = await probeHosts({
          data: { inputs: slice.map((row) => row.input) },
          signal: controller.signal,
        });
        if (generation.current !== gen) return;
        setRows((prev) =>
          prev.map((row) => {
            const index = slice.findIndex((item) => item.id === row.id);
            if (index === -1) return row;
            return { ...row, job: "done", result: results[index] ?? null };
          }),
        );
      } catch {
        if (generation.current !== gen) return;
        setRows((prev) => prev.map((row) => (ids.has(row.id) ? { ...row, job: "error" } : row)));
      }
    }

    if (generation.current === gen) setScanning(false);
  }

  const up = rows.filter((row) => row.result?.status === "up").length;
  const down = rows.filter((row) => row.result?.status === "down").length;
  const unresolved = rows.filter((row) => row.result?.status === "unresolved").length;
  const checked = rows.filter((row) => row.job === "done" || row.job === "error").length;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
      <Panel title="Hosts">
        <div className="flex flex-col gap-3">
          <Textarea
            aria-label="Hosts to check"
            value={hostsText}
            onChange={(event) => setHostsText(event.target.value)}
            disabled={scanning}
            spellCheck={false}
            rows={12}
            placeholder="One host per line"
          />
          <p className="text-xs leading-relaxed text-muted">
            One per line: a hostname, an IP address, or host:port. Lines starting with # are
            ignored.
          </p>
          <div className="flex items-center justify-between gap-3">
            <span id="hosts-count" className="text-sm text-muted">
              {queued === 0
                ? "Add a host above to start."
                : `${queued} ${queued === 1 ? "host" : "hosts"}`}
              {queued > MAX_HOSTS_PER_SCAN ? ` (first ${MAX_HOSTS_PER_SCAN} are scanned)` : ""}
            </span>
            <div className="flex gap-2">
              {scanning ? (
                <Button type="button" variant="secondary" onClick={cancel}>
                  Cancel
                </Button>
              ) : null}
              <Button
                type="button"
                onClick={scan}
                disabled={scanning || queued === 0}
                aria-describedby="hosts-count"
              >
                {scanning ? "Checking…" : "Check hosts"}
              </Button>
            </div>
          </div>
        </div>
      </Panel>

      <Panel
        title="Results"
        bodyClassName="p-0"
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => downloadExcel(rows)}
            disabled={!complete}
          >
            <Download aria-hidden="true" />
            Export to Excel
          </Button>
        }
      >
        {rows.length === 0 ? (
          <Empty title="No results yet">Add hosts on the left and press Check hosts.</Empty>
        ) : (
          <>
            {scanning ? <Progress done={checked} total={rows.length} /> : null}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border px-4 py-3">
              <Tally kind="up" count={up}>
                Up
              </Tally>
              <Tally kind="down" count={down}>
                Down
              </Tally>
              <Tally kind="idle" count={unresolved}>
                Unresolved
              </Tally>
              {scanning ? (
                <span className="text-sm text-muted">
                  Checked {checked} of {rows.length}
                </span>
              ) : null}
            </div>
            <div className={tableWrap}>
              <table className="w-full text-left text-sm">
                <thead className={tableHead}>
                  <tr>
                    <th className={th}>Host</th>
                    <th className={th}>IP addresses</th>
                    <th className={th}>Latency</th>
                    <th className={th}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} className={tr}>
                      <td className={`${td} align-top font-mono text-fg`}>{row.input}</td>
                      <td className={`${td} align-top font-mono text-muted`}>
                        {row.result?.addresses.map((addr) => addr.ip).join(", ") || "—"}
                      </td>
                      <td className={`${td} align-top font-mono tabular-nums text-muted`}>
                        {row.result?.latencyMs != null ? `${row.result.latencyMs} ms` : "—"}
                      </td>
                      <td className={`${td} align-top`}>
                        <StatusCell row={row} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}

function StatusCell({ row }: { row: ProbeRow }) {
  if (row.job === "queued") return <Status kind="off">Waiting</Status>;
  if (row.job === "scanning") return <Status kind="off">Checking…</Status>;
  if (row.job === "error") return <Status kind="down">Error</Status>;
  if (row.job === "cancelled") return <Status kind="off">Cancelled</Status>;
  const status = row.result?.status;
  if (status === "up") return <Status kind="up">Up</Status>;
  if (status === "down") return <Status kind="down">Down</Status>;
  return <Status kind="idle">Unresolved</Status>;
}

/** One quiet line under a tool's description when the role can look but not change what is saved there. */
function ReadOnlyLine({
  area,
  title,
  permissions,
}: {
  area: AreaId;
  title: string;
  permissions: Permissions;
}) {
  let levels: string[];
  try {
    levels = areaOf(area).levels;
  } catch {
    return null;
  }
  if (
    !levels.includes("manage") ||
    allows(permissions, area, "manage") ||
    !allows(permissions, area, "view")
  )
    return null;
  const text = allows(permissions, area, "use")
    ? `Your role can use ${title} but not change what is saved in it.`
    : `Your role can view ${title} but not change it.`;
  return <p className="mt-1 text-xs text-faint">{text}</p>;
}
