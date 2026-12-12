import { createFileRoute, redirect } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { ScanMethodsEditor } from "@/components/scan-methods";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { Status, Tally } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { useVendors } from "@/lib/oui/use-vendors";
import { downloadSubnetExcel } from "@/lib/subnet/excel";
import { getSubnetCoreSwitches, scanSubnetChunk } from "@/lib/subnet/functions";
import { useAdvanced } from "@/lib/license/use-advanced";
import { cleanMethods, describeMethods, SCAN_PARALLEL, type ScanMethods } from "@/lib/scan/methods";
import { parseSubnet } from "@/lib/subnet/parse";
import { useSwitchLogin } from "@/lib/macfind/use-login";
import type { SubnetRow } from "@/lib/subnet/types";

// One request checks this many addresses at the same time (the same pace the time estimate uses).
const CHUNK = SCAN_PARALLEL;
const METHODS_KEY = "portbee.subnet-scan-methods";
/** What Subnet Scan does without Advanced settings, as a starting point for choosing. */
const STARTING_METHODS: ScanMethods = { icmp: true, tcp: [22, 80, 443], udp: [], arp: false };

export const Route = createFileRoute("/subnet")({
  beforeLoad: () => {
    throw redirect({ to: "/" });
  },
});

export function SubnetPanel() {
  const [address, setAddress] = useState("");
  const [mask, setMask] = useState("");
  const [rows, setRows] = useState<SubnetRow[]>([]);
  const [scanning, setScanning] = useState(false);
  const [onlyUp, setOnlyUp] = useState(false);
  const generation = useRef(0);
  const login = useSwitchLogin();
  const advanced = useAdvanced();
  const [methods, setMethods] = useState<ScanMethods>(STARTING_METHODS);
  const [core, setCore] = useState<{ name: string; ip: string }[] | null>(null);
  // The methods chosen are remembered in this browser, for the next scan.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(METHODS_KEY);
      if (saved) setMethods(cleanMethods(JSON.parse(saved)));
    } catch {
      // Storage blocked or bad data: start from the usual methods.
    }
  }, []);
  useEffect(() => {
    if (advanced)
      void getSubnetCoreSwitches()
        .then(setCore)
        .catch(() => setCore(null));
  }, [advanced]);
  function chooseMethods(next: ScanMethods) {
    setMethods(next);
    try {
      window.localStorage.setItem(METHODS_KEY, JSON.stringify(next));
    } catch {
      // Not remembered: fine.
    }
  }

  const parsed = useMemo(() => parseSubnet(address, mask), [address, mask]);
  const parseError =
    address.trim() || mask.trim() ? ("error" in parsed ? parsed.error : null) : null;
  const hostCount = "hosts" in parsed ? parsed.hosts.length : 0;

  const complete =
    rows.length > 0 && !scanning && rows.every((row) => row.job === "done" || row.job === "error");
  const upCount = rows.filter((row) => row.result?.status === "up").length;
  const visible = onlyUp ? rows.filter((row) => row.result?.status === "up") : rows;
  const doneCount = rows.filter((row) => row.job === "done" || row.job === "error").length;

  async function scan() {
    if ("error" in parsed) return;
    const gen = ++generation.current;
    const initial: SubnetRow[] = parsed.hosts.map((ip) => ({
      ip,
      job: "queued",
      result: null,
    }));
    setRows(initial);
    setScanning(true);

    for (let offset = 0; offset < initial.length; offset += CHUNK) {
      if (generation.current !== gen) return;
      const slice = initial.slice(offset, offset + CHUNK);
      const ips = new Set(slice.map((row) => row.ip));
      setRows((prev) => prev.map((row) => (ips.has(row.ip) ? { ...row, job: "scanning" } : row)));
      try {
        const results = await scanSubnetChunk({
          data: {
            ips: slice.map((row) => row.ip),
            ...login.send,
            ...(advanced ? { methods: cleanMethods(methods) } : {}),
          },
        });
        if (generation.current !== gen) return;
        const byIp = new Map(results.map((item) => [item.ip, item]));
        setRows((prev) =>
          prev.map((row) => {
            const result = byIp.get(row.ip);
            if (!result) return row;
            return { ...row, job: "done", result };
          }),
        );
      } catch {
        if (generation.current !== gen) return;
        setRows((prev) => prev.map((row) => (ips.has(row.ip) ? { ...row, job: "error" } : row)));
      }
    }

    if (generation.current === gen) setScanning(false);
  }

  function stop() {
    generation.current += 1;
    setScanning(false);
    setRows((prev) =>
      prev.map((row) =>
        row.job === "queued" || row.job === "scanning" ? { ...row, job: "error" } : row,
      ),
    );
  }

  const downCount = rows.filter((row) => row.result?.status === "down").length;
  const vendorOf = useVendors(rows.map((row) => row.result?.mac));

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
      <Panel title="Subnet">
        <div className="flex flex-col gap-4">
          <Field label="Subnet address" hint="Like 192.168.1.0.">
            <Input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              disabled={scanning}
              spellCheck={false}
              className="font-mono"
            />
          </Field>
          <Field label="Mask" hint="Dotted mask or prefix length, such as 255.255.255.0 or 24.">
            <Input
              value={mask}
              onChange={(event) => setMask(event.target.value)}
              disabled={scanning}
              spellCheck={false}
              className="font-mono"
            />
          </Field>

          {parseError ? (
            <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
              {parseError}
            </p>
          ) : "hosts" in parsed ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-md bg-raised px-3 py-2.5 text-sm">
              <dt className="text-muted">Network</dt>
              <dd className="font-mono text-fg">
                {parsed.network}/{parsed.prefix}
              </dd>
              <dt className="text-muted">Mask</dt>
              <dd className="font-mono text-fg">{parsed.mask}</dd>
              <dt className="text-muted">Addresses</dt>
              <dd className="font-mono text-fg">{hostCount}</dd>
            </dl>
          ) : null}

          <div className="flex gap-2">
            <Button
              type="button"
              className="flex-1"
              onClick={scan}
              disabled={scanning || !!parseError || hostCount === 0}
              whyDisabled={
                !scanning &&
                !parseError &&
                hostCount === 0 &&
                "Type a subnet first, like 192.168.1.0/24."
              }
            >
              {scanning ? `Scanning ${doneCount}/${hostCount}` : "Scan subnet"}
            </Button>
            {scanning ? (
              <Button type="button" variant="secondary" onClick={stop}>
                Stop
              </Button>
            ) : null}
          </div>
          <AdvancedSection
            summary={describeMethods(cleanMethods(methods))}
            locked="Scan methods: choose how addresses are found (ping, TCP and UDP ports, the core switches' ARP table), with the time each takes."
          >
            <ScanMethodsEditor
              value={methods}
              onChange={chooseMethods}
              addresses={hostCount || 254}
              core={core}
              disabled={scanning}
            />
          </AdvancedSection>
        </div>
      </Panel>

      <Panel
        title="Results"
        bodyClassName="p-0"
        actions={
          <>
            <label className="flex items-center gap-2 text-[13px] text-muted">
              <input
                type="checkbox"
                checked={onlyUp}
                onChange={(event) => setOnlyUp(event.target.checked)}
                className="size-4"
              />
              Up only
            </label>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => downloadSubnetExcel(rows)}
              disabled={!complete}
            >
              <Download aria-hidden="true" />
              Export to Excel
            </Button>
          </>
        }
      >
        {rows.length === 0 ? (
          <Empty title="No results yet">Check the subnet on the left and press Scan subnet.</Empty>
        ) : (
          <>
            {scanning ? <Progress done={doneCount} total={rows.length} /> : null}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border px-4 py-3">
              <Tally kind="up" count={upCount}>
                Up
              </Tally>
              <Tally kind="down" count={downCount}>
                Down
              </Tally>
              {scanning ? (
                <span className="text-sm text-muted">
                  Checked {doneCount} of {rows.length}
                </span>
              ) : null}
            </div>
            <div className={tableWrap}>
              <table className="w-full text-left text-sm">
                <thead className={tableHead}>
                  <tr>
                    <th className={th}>#</th>
                    <th className={th}>IP</th>
                    <th className={th}>Status</th>
                    <th className={th}>Hostname</th>
                    <th className={th}>MAC</th>
                    <th className={th}>Vendor</th>
                    <th className={th}>Latency</th>
                    <th className={th}>TTL</th>
                    <th className={th}>Open ports</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row, index) => (
                    <tr key={row.ip} className={tr}>
                      <td className={`${td} tabular-nums text-muted`}>{index + 1}</td>
                      <td className={`${td} font-mono text-fg`}>{row.ip}</td>
                      <td className={td}>
                        <StatusCell row={row} />
                      </td>
                      <td className={`${td} font-mono text-muted`}>
                        {row.result?.hostname || "—"}
                      </td>
                      <td className={`${td} font-mono text-muted`}>{row.result?.mac || "—"}</td>
                      <td className={`${td} text-muted`}>{vendorOf(row.result?.mac) ?? "—"}</td>
                      <td className={`${td} font-mono tabular-nums text-muted`}>
                        {row.result?.latencyMs != null ? `${row.result.latencyMs} ms` : "—"}
                      </td>
                      <td className={`${td} font-mono tabular-nums text-muted`}>
                        {row.result?.ttl ?? "—"}
                      </td>
                      <td className={`${td} font-mono text-muted`}>
                        {row.result?.openPorts.length ? row.result.openPorts.join(", ") : "—"}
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

function StatusCell({ row }: { row: SubnetRow }) {
  if (row.job === "queued") return <Status kind="off">Waiting</Status>;
  if (row.job === "scanning") return <Status kind="off">Checking…</Status>;
  if (row.job === "error" && !row.result) return <Status kind="down">Error</Status>;
  const by = row.result?.foundBy;
  return row.result?.status === "up" ? (
    <Status kind="up">{by && by !== "ICMP" ? `Up · ${by}` : "Up"}</Status>
  ) : (
    <Status kind="down">Down</Status>
  );
}
