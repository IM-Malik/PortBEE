import { useNavChoice } from "@/lib/nav/context";
import { Play, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { LatencyChart, type ChartPoint } from "@/components/latency-chart";
import { useAdvanced } from "@/lib/license/use-advanced";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Field, Panel } from "@/components/ui/panel";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Status } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { formatMs } from "@/lib/diag/format";
import { pingTarget, pollTrace, startTrace, stopTrace } from "@/lib/diag/functions";
import type { TraceHop } from "@/lib/diag/parse";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

type Mode = "ping" | "trace";
const MAX_RUN_MS = 30 * 60 * 1000; // a ping run stops by itself after 30 minutes
const MAX_SAMPLES = 9000; // and never keeps more than this many replies
const GAPS = [
  { ms: 200, label: "0.2 s" },
  { ms: 500, label: "0.5 s" },
  { ms: 1000, label: "1 s" },
  { ms: 2000, label: "2 s" },
  { ms: 5000, label: "5 s" },
];
const selectClass =
  "h-9 w-full min-w-0 rounded-md border border-field bg-surface px-2 text-sm text-fg";

const MODES: { id: Mode; label: string }[] = [
  { id: "ping", label: "Ping" },
  { id: "trace", label: "Traceroute" },
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (error: unknown, fallback: string) => friendlyError(error, fallback);

export function PingPanel() {
  const [host, setHost] = useState("");
  // Ping or traceroute is in the address (?tool=ping&mode=trace), so Back and links open the same one.
  const [mode, setMode] = useNavChoice<Mode>("ping", "mode", ["ping", "trace"], "ping");

  const [samples, setSamples] = useState<ChartPoint[]>([]);
  const [pinging, setPinging] = useState(false);
  const [pingError, setPingError] = useState<string | null>(null);
  const [pingedHost, setPingedHost] = useState("");
  const pingRun = useRef(0);

  const [hops, setHops] = useState<TraceHop[]>([]);
  const [tracing, setTracing] = useState(false);
  const [traceDone, setTraceDone] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [tracedHost, setTracedHost] = useState("");
  const traceRun = useRef(0);
  const traceId = useRef<string | null>(null);

  // Advanced settings (Pro and Enterprise). Without them: 56-byte pings once a second; a 30-hop UDP trace.
  const advanced = useAdvanced();
  const [size, setSize] = useState("");
  const [dontFragment, setDontFragment] = useState(false);
  const [gap, setGap] = useState(1000);
  const [maxHops, setMaxHops] = useState(30);
  const [protocol, setProtocol] = useState<"udp" | "icmp" | "tcp">("udp");
  const [tracePort, setTracePort] = useState("443");
  const sizeNumber = size.trim() === "" ? null : Number(size);
  const sizeBad =
    sizeNumber !== null && (!Number.isInteger(sizeNumber) || sizeNumber < 0 || sizeNumber > 9000);
  const pingOptions = advanced ? { size: sizeBad ? null : sizeNumber, dontFragment } : {};
  const pingGap = advanced ? gap : 1000;
  const traceOptions = advanced
    ? {
        maxHops,
        protocol,
        ...(protocol === "tcp"
          ? { port: Math.min(65535, Math.max(1, Number(tracePort) || 443)) }
          : {}),
      }
    : {};

  // Stop anything still running when the page goes away.
  useEffect(() => {
    return () => {
      pingRun.current += 1;
      traceRun.current += 1;
      if (traceId.current) void stopTrace({ data: { id: traceId.current } }).catch(() => undefined);
    };
  }, []);

  function stopPing() {
    pingRun.current += 1;
    setPinging(false);
  }

  async function stopRoute() {
    traceRun.current += 1;
    setTracing(false);
    const id = traceId.current;
    if (id) await stopTrace({ data: { id } }).catch(() => undefined);
  }

  async function startPing() {
    const target = host.trim();
    if (!target) return;
    await stopRoute();
    const run = ++pingRun.current;
    setSamples([]);
    setPingError(null);
    setPingedHost(target);
    setPinging(true);
    let count = 0;
    const startedAt = Date.now();
    const every = pingGap;
    const options = pingOptions;
    while (pingRun.current === run && count < MAX_SAMPLES && Date.now() - startedAt < MAX_RUN_MS) {
      const began = Date.now();
      try {
        const result = await pingTarget({ data: { host: target, ...options } });
        if (pingRun.current !== run) return;
        count += 1;
        setSamples((previous) => [
          ...previous,
          { n: count, ms: result.ok ? result.ms : null, note: result.note },
        ]);
      } catch (error) {
        if (pingRun.current === run) {
          setPingError(messageOf(error, "Ping failed."));
          setPinging(false);
        }
        return;
      }
      const wait = every - (Date.now() - began);
      if (wait > 0) await sleep(wait);
    }
    if (pingRun.current === run) {
      setPinging(false);
      if (count >= MAX_SAMPLES || Date.now() - startedAt >= MAX_RUN_MS)
        setPingError("Stopped after 30 minutes. Press Start to keep going.");
    }
  }

  async function startRoute() {
    const target = host.trim();
    if (!target) return;
    stopPing();
    await stopRoute();
    const run = ++traceRun.current;
    setHops([]);
    setTraceError(null);
    setTraceDone(false);
    setTracedHost(target);
    setTracing(true);
    let id: string;
    try {
      id = (await startTrace({ data: { host: target, ...traceOptions } })).id;
    } catch (error) {
      if (traceRun.current === run) {
        setTraceError(messageOf(error, "Could not start the trace."));
        setTracing(false);
      }
      return;
    }
    traceId.current = id;
    while (traceRun.current === run) {
      try {
        const progress = await pollTrace({ data: { id } });
        if (traceRun.current !== run) return;
        setHops(progress.hops);
        if (progress.error) setTraceError(progress.error);
        if (progress.done) {
          setTraceDone(true);
          setTracing(false);
          return;
        }
      } catch (error) {
        if (traceRun.current === run) {
          setTraceError(messageOf(error, "Lost track of the trace."));
          setTracing(false);
        }
        return;
      }
      await sleep(600);
    }
  }

  function changeMode(next: Mode) {
    setMode(next);
  }
  // Whatever changed the mode (the buttons, or Back and Forward), what was running stops.
  const shownMode = useRef(mode);
  useEffect(() => {
    if (shownMode.current === mode) return;
    shownMode.current = mode;
    stopPing();
    void stopRoute();
  }, [mode]);

  const stats = useMemo(() => {
    const answered = samples.filter((sample) => sample.ms !== null);
    const values = answered.map((sample) => sample.ms as number);
    let jitterTotal = 0;
    let jitterCount = 0;
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1].ms;
      const b = samples[i].ms;
      if (a !== null && b !== null) {
        jitterTotal += Math.abs(b - a);
        jitterCount += 1;
      }
    }
    return {
      sent: samples.length,
      received: answered.length,
      loss: samples.length ? ((samples.length - answered.length) / samples.length) * 100 : 0,
      last: samples.length ? samples[samples.length - 1].ms : null,
      min: values.length ? Math.min(...values) : null,
      max: values.length ? Math.max(...values) : null,
      avg: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
      jitter: jitterCount ? jitterTotal / jitterCount : null,
    };
  }, [samples]);

  const running = mode === "ping" ? pinging : tracing;
  const maxHop = Math.max(1, ...hops.map((hop) => hop.avgMs ?? 0));
  const lastHops = hops.slice(-3);
  const silentTail =
    traceDone && lastHops.length === 3 && lastHops.every((hop) => hop.times.length === 0);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
      <Panel title="Target">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (running) return;
            void (mode === "ping" ? startPing() : startRoute());
          }}
        >
          <Field label="Host or IP address" hint="Like 10.53.31.1 or example.com.">
            <Input
              value={host}
              onChange={(event) => setHost(event.target.value)}
              spellCheck={false}
              className="font-mono"
              autoFocus
            />
          </Field>
          <Segmented
            name="diag-mode"
            label="Tool"
            value={mode}
            options={MODES}
            onChange={changeMode}
          />
          <p className="text-xs leading-relaxed text-muted">
            {mode === "ping"
              ? `Sends one ping ${pingGap === 1000 ? "a second" : `every ${GAPS.find((item) => item.ms === pingGap)?.label ?? "second"}`} and graphs the response time until you press Stop (it stops by itself after 30 minutes).`
              : "Lists every router between the PortBee server and the target, with how long each takes to answer. It can take up to a minute."}
          </p>
          {mode === "ping" ? (
            <AdvancedSection
              summary={
                [
                  sizeNumber !== null && !sizeBad ? `${sizeNumber} bytes` : null,
                  dontFragment ? "don't fragment" : null,
                  gap !== 1000 ? `every ${GAPS.find((item) => item.ms === gap)?.label}` : null,
                ]
                  .filter(Boolean)
                  .join(", ") || "standard"
              }
              locked="Ping options: packet size and don't fragment (to find the path's MTU), and how often to ping."
            >
              <div className="flex flex-col gap-3">
                <Field
                  label="Packet size (bytes of data)"
                  hint="Empty: the standard 56 (32 on Windows). For a 1500 MTU path, 1472 is the largest that fits without fragmenting."
                >
                  <Input
                    value={size}
                    onChange={(event) => setSize(event.target.value.replace(/\D/g, "").slice(0, 4))}
                    inputMode="numeric"
                    placeholder="56"
                    disabled={pinging}
                    className="font-mono"
                  />
                </Field>
                {sizeBad ? <p className="text-xs text-down">Use a size from 0 to 9000.</p> : null}
                <label className="flex items-start gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    checked={dontFragment}
                    onChange={(event) => setDontFragment(event.target.checked)}
                    disabled={pinging}
                    className="mt-0.5 size-4 accent-accent"
                  />
                  <span>
                    Don't fragment
                    <span className="block text-xs text-muted">
                      Sets the DF bit: a packet too big for the path fails instead of being split,
                      so you can find its MTU.
                    </span>
                  </span>
                </label>
                <Field label="Ping every">
                  <select
                    value={gap}
                    onChange={(event) => setGap(Number(event.target.value))}
                    disabled={pinging}
                    className={selectClass}
                  >
                    {GAPS.map((item) => (
                      <option key={item.ms} value={item.ms}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            </AdvancedSection>
          ) : (
            <AdvancedSection
              summary={`${protocol.toUpperCase()}${protocol === "tcp" ? ` ${tracePort || 443}` : ""}, up to ${maxHops} hops`}
              locked="Traceroute options: the most hops to try, and whether to trace with UDP, ICMP or TCP (to a port a firewall lets through)."
            >
              <div className="flex flex-col gap-3">
                <Field
                  label="Most hops"
                  hint="It stops after this many routers. 30 is enough for almost any path."
                >
                  <select
                    value={maxHops}
                    onChange={(event) => setMaxHops(Number(event.target.value))}
                    disabled={tracing}
                    className={selectClass}
                  >
                    {[8, 15, 30, 45, 64].map((hops) => (
                      <option key={hops} value={hops}>
                        {hops}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label="Trace with"
                  hint="UDP is the standard. ICMP works like Windows' tracert. TCP to a port such as 443 gets through firewalls that drop the others. ICMP and TCP need the installer's --raw-trace option on Linux."
                >
                  <select
                    value={protocol}
                    onChange={(event) => setProtocol(event.target.value as "udp" | "icmp" | "tcp")}
                    disabled={tracing}
                    className={selectClass}
                  >
                    <option value="udp">UDP</option>
                    <option value="icmp">ICMP</option>
                    <option value="tcp">TCP</option>
                  </select>
                </Field>
                {protocol === "tcp" ? (
                  <Field label="TCP port">
                    <Input
                      value={tracePort}
                      onChange={(event) =>
                        setTracePort(event.target.value.replace(/\D/g, "").slice(0, 5))
                      }
                      inputMode="numeric"
                      disabled={tracing}
                      className="font-mono"
                    />
                  </Field>
                ) : null}
              </div>
            </AdvancedSection>
          )}
          {running ? (
            // The keys matter: Stop and Start sit in the same spot, and without them React would reuse one
            // button and turn it into a submit button in the middle of the click, restarting what was just stopped.
            <Button
              key="stop"
              type="button"
              variant="secondary"
              onClick={() => (mode === "ping" ? stopPing() : void stopRoute())}
            >
              <Square aria-hidden="true" />
              Stop
            </Button>
          ) : (
            <Button
              key="start"
              type="submit"
              disabled={!host.trim()}
              whyDisabled="Type a host or IP address first."
            >
              <Play aria-hidden="true" />
              {mode === "ping" ? "Start ping" : "Start traceroute"}
            </Button>
          )}
        </form>
      </Panel>

      {mode === "ping" ? (
        <Panel
          title={pingedHost ? `Latency to ${pingedHost}` : "Latency"}
          bodyClassName="p-0"
          actions={
            samples.length > 0 && !pinging ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setSamples([])}>
                Clear
              </Button>
            ) : null
          }
        >
          {pingError ? (
            <p className="m-4 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
              {pingError}
            </p>
          ) : null}
          {samples.length === 0 && !pinging ? (
            <Empty title="Nothing running">
              Enter a host and press Start ping to watch its latency.
            </Empty>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-4 lg:grid-cols-8">
                <Stat label="Sent" value={String(stats.sent)} />
                <Stat label="Received" value={String(stats.received)} />
                <Stat
                  label="Loss"
                  value={`${stats.loss < 10 && stats.loss > 0 ? stats.loss.toFixed(1) : Math.round(stats.loss)}%`}
                  tone={stats.loss === 0 ? "up" : stats.loss < 5 ? "idle" : "down"}
                />
                <Stat
                  label="Last"
                  value={stats.last !== null ? formatMs(stats.last) : stats.sent ? "lost" : "—"}
                />
                <Stat label="Min" value={stats.min !== null ? formatMs(stats.min) : "—"} />
                <Stat label="Avg" value={stats.avg !== null ? formatMs(stats.avg) : "—"} />
                <Stat label="Max" value={stats.max !== null ? formatMs(stats.max) : "—"} />
                <Stat label="Jitter" value={stats.jitter !== null ? formatMs(stats.jitter) : "—"} />
              </dl>
              <div className="px-2 py-3">
                <LatencyChart points={samples} />
              </div>
              <p className="border-t border-border px-4 py-2.5 text-xs text-muted">
                The graph shows the last 2 minutes. Red marks are pings that got no answer.
                Statistics cover the whole run.
              </p>
            </>
          )}
        </Panel>
      ) : (
        <Panel title={tracedHost ? `Route to ${tracedHost}` : "Route"} bodyClassName="p-0">
          {traceError ? (
            <p className="m-4 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
              {traceError}
            </p>
          ) : null}
          {hops.length === 0 && !tracing ? (
            traceError ? null : (
              <Empty title="Nothing running">
                Enter a host and press Start traceroute to see the path.
              </Empty>
            )
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-border px-4 py-3 text-sm text-muted">
                {tracing ? (
                  <Status kind="idle">
                    Tracing… {hops.length} {hops.length === 1 ? "hop" : "hops"} so far
                  </Status>
                ) : (
                  <span>
                    {hops.length} {hops.length === 1 ? "hop" : "hops"}
                    {traceError ? "" : " · finished"}
                  </span>
                )}
              </div>
              <div className={tableWrap}>
                <table className="w-full text-left text-sm">
                  <thead className={tableHead}>
                    <tr>
                      <th className={th}>Hop</th>
                      <th className={th}>Router</th>
                      <th className={cn(th, "w-[45%]")}>Response time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hops.map((hop) => (
                      <tr key={hop.hop} className={tr}>
                        <td className={cn(td, "tabular-nums text-muted")}>{hop.hop}</td>
                        <td className={td}>
                          {hop.address ? (
                            <>
                              <span className="font-mono text-fg">{hop.address}</span>
                              {hop.name ? (
                                <span className="block text-xs text-muted">{hop.name}</span>
                              ) : null}
                            </>
                          ) : (
                            <span className="text-muted">No reply</span>
                          )}
                        </td>
                        <td className={td}>
                          {hop.avgMs !== null ? (
                            <div className="flex items-center gap-3">
                              <div
                                className="h-2 flex-1 overflow-hidden rounded-full bg-raised"
                                aria-hidden="true"
                              >
                                <div
                                  className="h-full rounded-full bg-accent"
                                  style={{ width: `${Math.max(2, (hop.avgMs / maxHop) * 100)}%` }}
                                />
                              </div>
                              <span className="w-16 shrink-0 text-right font-mono text-[13px] tabular-nums text-fg">
                                {formatMs(hop.avgMs)}
                              </span>
                              {hop.lost > 0 ? (
                                <span className="shrink-0 text-xs text-idle">{hop.lost} lost</span>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-xs text-muted">{hop.lost} probes, no answer</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {silentTail ? (
                <p className="border-t border-border px-4 py-3 text-xs leading-relaxed text-muted">
                  The last hops did not answer. Many networks and firewalls block traceroute
                  replies, so the target may still be reachable.
                </p>
              ) : null}
            </>
          )}
        </Panel>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "up" | "idle" | "down";
}) {
  return (
    <div className="bg-surface px-3 py-2.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 font-mono text-sm font-semibold tabular-nums text-fg",
          tone === "up" && "text-up",
          tone === "idle" && "text-idle",
          tone === "down" && "text-down",
        )}
      >
        {value}
      </dd>
    </div>
  );
}
