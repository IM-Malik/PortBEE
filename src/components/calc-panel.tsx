import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Empty } from "@/components/ui/empty";
import { fieldClass, Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { calcSubnet, ipInSubnet, splitSubnet } from "@/lib/calc/subnet";
import { copyText } from "@/lib/copy";
import { cn } from "@/lib/utils";

export function CalcPanel() {
  const [input, setInput] = useState("");
  const [check, setCheck] = useState("");
  const [splitTo, setSplitTo] = useState<number | null>(null);

  const info = useMemo(() => calcSubnet(input), [input]);
  const ok = "error" in info ? null : info;

  // Offer sizes from one bit smaller up to /30, and keep the choice valid when the network changes.
  const splitOptions = ok
    ? Array.from({ length: Math.max(0, 30 - ok.prefix) }, (_, i) => ok.prefix + 1 + i)
    : [];
  const chosen =
    ok && splitTo !== null && splitTo > ok.prefix && splitTo <= 30
      ? splitTo
      : (splitOptions[0] ?? null);
  const split = ok && chosen !== null ? splitSubnet(ok, chosen, 256) : null;

  const membership = ok && check.trim() ? ipInSubnet(ok, check) : null;

  function copyAll() {
    if (!ok || chosen === null || !split) return;
    const all = splitSubnet(ok, chosen, Math.min(split.total, 4096)).pieces.map(
      (piece) => piece.cidr,
    );
    void copyText(all.join("\n"));
  }

  const rows: { label: string; value: string }[] = ok
    ? [
        { label: "Network", value: `${ok.network}/${ok.prefix}` },
        { label: "Network address", value: ok.network },
        { label: "Broadcast address", value: ok.broadcast },
        { label: "First usable", value: ok.firstUsable },
        { label: "Last usable", value: ok.lastUsable },
        { label: "Usable hosts", value: ok.usable.toLocaleString("en-US") },
        { label: "Total addresses", value: ok.total.toLocaleString("en-US") },
        { label: "Subnet mask", value: ok.mask },
        { label: "Wildcard mask", value: ok.wildcard },
        { label: "Prefix length", value: `/${ok.prefix}` },
      ]
    : [];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
      <div className="flex flex-col gap-5">
        <Panel title="Network">
          <div className="flex flex-col gap-4">
            <Field
              label="Address and prefix"
              hint="Such as 10.1.2.3/24, 10.1.2.3 255.255.255.0, or a wildcard like 10.1.2.3 0.0.0.255."
            >
              <Input
                value={input}
                onChange={(event) => setInput(event.target.value)}
                spellCheck={false}
                className="font-mono"
                autoFocus
              />
            </Field>
            {"error" in info && input.trim() ? (
              <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
                {info.error}
              </p>
            ) : null}
          </div>
        </Panel>

        <Panel title="Is an address inside?">
          <div className="flex flex-col gap-3">
            <Input
              aria-label="Address to check"
              value={check}
              onChange={(event) => setCheck(event.target.value)}
              placeholder="An IP address"
              spellCheck={false}
              disabled={!ok}
              className="font-mono"
            />
            {membership === null ? (
              <p className="text-xs text-muted">
                Type an address to see whether it belongs to this network.
              </p>
            ) : typeof membership === "boolean" ? (
              <p className={cn("text-sm font-medium", membership ? "text-up" : "text-down")}>
                {check.trim()} is {membership ? "inside" : "not inside"} {ok?.network}/{ok?.prefix}
              </p>
            ) : (
              <p className="text-sm text-down">{membership.error}</p>
            )}
          </div>
        </Panel>
      </div>

      <div className="flex flex-col gap-5">
        <Panel title="Result" bodyClassName="p-0">
          {ok ? (
            <>
              <dl className="divide-y divide-border">
                {rows.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-4 px-4 py-2"
                  >
                    <dt className="text-sm text-muted">{row.label}</dt>
                    <dd className="flex items-center gap-1 font-mono text-sm text-fg">
                      {row.value}
                      <CopyButton value={row.value} label={`Copy ${row.label.toLowerCase()}`} />
                    </dd>
                  </div>
                ))}
                <div className="flex items-center justify-between gap-4 px-4 py-2">
                  <dt className="text-sm text-muted">Address type</dt>
                  <dd className="text-sm text-fg">{ok.kind}</dd>
                </div>
              </dl>
            </>
          ) : (
            <Empty title="No result yet">Enter a network on the left, such as 10.53.31.0/24.</Empty>
          )}
        </Panel>

        {ok && splitOptions.length > 0 && split ? (
          <Panel
            title="Split into smaller subnets"
            bodyClassName="p-0"
            actions={
              <>
                <select
                  aria-label="New prefix length"
                  value={chosen ?? ""}
                  onChange={(event) => setSplitTo(Number(event.target.value))}
                  className={cn(fieldClass, "h-8 w-auto px-2 font-mono text-[13px]")}
                >
                  {splitOptions.map((prefix) => (
                    <option key={prefix} value={prefix}>
                      /{prefix} ({(2 ** (prefix - ok.prefix)).toLocaleString("en-US")} subnets)
                    </option>
                  ))}
                </select>
                <Button type="button" variant="secondary" size="sm" onClick={copyAll}>
                  Copy list
                </Button>
              </>
            }
          >
            <div className={tableWrap}>
              <table className="w-full text-left text-sm">
                <thead className={tableHead}>
                  <tr>
                    <th className={th}>Subnet</th>
                    <th className={th}>Usable range</th>
                    <th className={th}>Broadcast</th>
                    <th className={th}>Hosts</th>
                  </tr>
                </thead>
                <tbody>
                  {split.pieces.map((piece) => (
                    <tr key={piece.cidr} className={tr}>
                      <td className={cn(td, "font-mono font-medium text-fg")}>{piece.cidr}</td>
                      <td className={cn(td, "font-mono text-muted")}>
                        {piece.first} – {piece.last}
                      </td>
                      <td className={cn(td, "font-mono text-muted")}>{piece.broadcast}</td>
                      <td className={cn(td, "tabular-nums text-muted")}>
                        {piece.usable.toLocaleString("en-US")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {split.total > split.pieces.length ? (
              <p className="border-t border-border px-4 py-3 text-xs text-muted">
                Showing the first {split.pieces.length} of {split.total.toLocaleString("en-US")}{" "}
                subnets. “Copy list” copies up to 4,096.
              </p>
            ) : null}
          </Panel>
        ) : null}
      </div>
    </div>
  );
}
