import { CheckCircle2, Plus, SearchCheck, X, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseCidr } from "@/lib/ipam/cidr";
import { fmt } from "@/lib/ipam/format";
import { checkBlock, findFreeBlocks, type Range } from "@/lib/ipam/free";
import type { IpamNet } from "@/lib/ipam/types";
import { intToIp, ipToInt } from "@/lib/subnet/parse";
import { cn } from "@/lib/utils";
import { selectClass } from "./styles";
import { useCan } from "@/lib/users/me";
import { friendlyError } from "@/lib/errors";

const SHOW = 12;

/** Finds blocks of a chosen size inside a network that nothing is using, and adds the one you pick. */
export function FreeFinder({
  net,
  nets,
  onAdd,
  onClose,
}: {
  net: IpamNet;
  nets: IpamNet[];
  onAdd: (cidr: string, name: string, vlan: string) => Promise<void>;
  onClose: () => void;
}) {
  const [prefix, setPrefix] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [vlan, setVlan] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The subnet someone already has in mind, to check on its own; and which end of the list to show.
  const [wanted, setWanted] = useState("");
  const [fromEnd, setFromEnd] = useState(false);
  const canEdit = useCan("ipam", "manage");

  const parent = parseCidr(net.cidr);
  const parentPrefix = "error" in parent ? 32 : parent.prefix;
  const options = Array.from(
    { length: Math.max(0, 30 - parentPrefix) },
    (_, i) => parentPrefix + 1 + i,
  );
  const chosen =
    prefix !== null && options.includes(prefix)
      ? prefix
      : options.includes(28)
        ? 28
        : (options[0] ?? null);

  const hasOwnAddresses =
    nets.every((row) => row.parentId !== net.id) &&
    (net.hosts.length > 0 || Object.keys(net.addresses ?? {}).length > 0);

  const result = useMemo(() => {
    if (chosen === null || "error" in parent) return null;
    const occupied: Range[] = [];
    for (const child of nets.filter((row) => row.parentId === net.id)) {
      const parsed = parseCidr(child.cidr);
      if (!("error" in parsed)) occupied.push({ start: parsed.start, end: parsed.end });
    }
    // Any address we know something about keeps its block off the list.
    for (const host of net.hosts) occupied.push({ start: ipToInt(host.ip), end: ipToInt(host.ip) });
    for (const ip of Object.keys(net.addresses ?? {}))
      occupied.push({ start: ipToInt(ip), end: ipToInt(ip) });
    return findFreeBlocks(
      { start: parent.start, end: parent.end },
      occupied,
      chosen,
      SHOW,
      fromEnd,
    );
  }, [chosen, nets, net, parent, fromEnd]);

  // "10.20.255.192/26", or just "10.20.255.192" with the size picked above.
  const check = useMemo(() => {
    const text = wanted.trim();
    if (!text || "error" in parent) return null;
    const parsed = parseCidr(text.includes("/") ? text : `${text}/${chosen ?? 32}`);
    if ("error" in parsed) return { error: parsed.error };
    const typed = text.split("/")[0].trim();
    const children = nets
      .filter((row) => row.parentId === net.id)
      .map((row) => ({ row, cidr: parseCidr(row.cidr) }))
      .filter(
        (
          item,
        ): item is {
          row: IpamNet;
          cidr: Exclude<ReturnType<typeof parseCidr>, { error: string }>;
        } => !("error" in item.cidr),
      )
      .map(({ row, cidr }) => ({
        cidr: cidr.cidr,
        name: row.name,
        start: cidr.start,
        end: cidr.end,
      }));
    const used = [...net.hosts.map((host) => host.ip), ...Object.keys(net.addresses ?? {})].map(
      ipToInt,
    );
    return {
      block: parsed,
      // An address inside the block, not its start: say which block that is.
      moved: typed !== parsed.network ? parsed.cidr : null,
      result: checkBlock(
        { start: parent.start, end: parent.end },
        { start: parsed.start, end: parsed.end },
        children,
        used,
      ),
    };
  }, [wanted, chosen, nets, net, parent]);

  async function add(cidr: string, fromCheck = false) {
    setBusy(cidr);
    setError(null);
    setMessage(null);
    try {
      await onAdd(cidr, name, vlan);
      setMessage(`Added ${cidr} to IPAM.`);
      if (fromCheck) setWanted("");
      setName("");
      setVlan("");
    } catch (err) {
      setError(friendlyError(err, "Could not add that subnet."));
    } finally {
      setBusy(null);
    }
  }

  if (options.length === 0) return null;

  return (
    <section aria-label="Find a free subnet" className="mb-4">
      <div className="overflow-hidden rounded-md border border-accent/40">
        <div className="flex items-center justify-between gap-3 border-b border-border bg-accent-soft px-3 py-2">
          <span className="flex items-center gap-2 text-sm font-semibold text-fg">
            <SearchCheck className="size-4 text-accent" aria-hidden="true" />
            Free subnets in <span className="font-mono">{net.cidr}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the free subnet finder"
            className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-x-3 gap-y-3 border-b border-border bg-raised/50 p-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-fg">Size</span>
            <select
              value={chosen ?? ""}
              onChange={(event) => {
                setPrefix(Number(event.target.value));
                setMessage(null);
              }}
              className={cn(selectClass, "w-auto font-mono")}
            >
              {options.map((value) => (
                <option key={value} value={value}>
                  /{value} ({fmt(value >= 31 ? 2 ** (32 - value) : 2 ** (32 - value) - 2)} hosts)
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-40 flex-1 flex-col gap-1.5">
            <span className="text-[13px] font-medium text-fg">Name for the new subnet</span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Optional"
              maxLength={80}
            />
          </label>
          <label className="flex w-24 flex-col gap-1.5">
            <span className="text-[13px] font-medium text-fg">VLAN</span>
            <Input
              value={vlan}
              onChange={(event) => setVlan(event.target.value)}
              placeholder="Optional"
              maxLength={16}
            />
          </label>
        </div>

        <div className="border-b border-border px-3 py-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-fg">Check a subnet</span>
            <Input
              value={wanted}
              onChange={(event) => {
                setWanted(event.target.value);
                setMessage(null);
              }}
              placeholder={`${"error" in parent ? "10.0.0.0" : parent.network}/${chosen ?? 24}, or just an address for a /${chosen ?? 24}`}
              spellCheck={false}
              className="max-w-sm font-mono"
            />
          </label>
          {check ? (
            <div className="mt-2 text-sm" role="status">
              {"error" in check ? (
                <p className="text-down">{check.error}</p>
              ) : (
                <>
                  {check.moved ? (
                    <p className="mb-1 text-xs text-muted">
                      That address is inside{" "}
                      <span className="font-mono text-fg">{check.moved}</span>; checking that block.
                    </p>
                  ) : null}
                  {check.result.status === "outside" ? (
                    <p className="flex items-center gap-1.5 text-down">
                      <XCircle className="size-4 shrink-0" aria-hidden="true" />
                      <span>
                        <span className="font-mono">{check.block.cidr}</span> isn't a subnet of{" "}
                        {net.cidr}.
                      </span>
                    </p>
                  ) : check.result.status === "free" ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <p className="flex items-center gap-1.5 text-up">
                        <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                        <span>
                          <span className="font-mono font-semibold">{check.block.cidr}</span> is
                          free
                        </span>
                      </p>
                      <span className="font-mono text-xs text-muted">
                        {check.block.prefix >= 31
                          ? check.block.network
                          : intToIp(check.block.start + 1)}{" "}
                        –{" "}
                        {intToIp(check.block.prefix >= 31 ? check.block.end : check.block.end - 1)}
                      </span>
                      <span className="text-xs text-muted">{fmt(check.block.usable)} hosts</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className={canEdit ? undefined : "hidden"}
                        disabled={busy !== null}
                        onClick={() => void add(check.block.cidr, true)}
                      >
                        <Plus aria-hidden="true" />
                        {busy === check.block.cidr ? "Adding…" : "Add to IPAM"}
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1">
                      <p className="flex items-center gap-1.5 text-down">
                        <XCircle className="size-4 shrink-0" aria-hidden="true" />
                        <span>
                          <span className="font-mono font-semibold">{check.block.cidr}</span> isn't
                          free.
                        </span>
                      </p>
                      {check.result.overlaps.length ? (
                        <p className="pl-5.5 text-xs text-muted">
                          Overlaps{" "}
                          {check.result.overlaps.slice(0, 5).map((item, index) => (
                            <span key={item.cidr}>
                              {index > 0 ? ", " : ""}
                              <span className="font-mono text-fg">{item.cidr}</span>
                              {item.name ? ` (${item.name})` : ""}
                            </span>
                          ))}
                          {check.result.overlaps.length > 5
                            ? ` and ${check.result.overlaps.length - 5} more`
                            : ""}
                          .
                        </p>
                      ) : null}
                      {check.result.used.length ? (
                        <p className="pl-5.5 text-xs text-muted">
                          {check.result.used.length === 1
                            ? "1 address in it is"
                            : `${check.result.used.length} addresses in it are`}{" "}
                          in use (answered a scan or reserved):{" "}
                          <span className="font-mono text-fg">
                            {check.result.used.slice(0, 6).join(", ")}
                          </span>
                          {check.result.used.length > 6
                            ? ` and ${check.result.used.length - 6} more`
                            : ""}
                          .
                        </p>
                      ) : null}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : null}
        </div>

        {result && result.blocks.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted">
            No free /{chosen} block fits in {net.cidr}. Try a smaller subnet size.
          </p>
        ) : null}

        {result && result.blocks.length > 0 ? (
          <ul className="divide-y divide-border">
            {result.blocks.map((block) => (
              <li
                key={block.cidr}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <span className="font-mono text-sm font-semibold text-fg">{block.cidr}</span>
                  <span className="ml-3 font-mono text-xs text-muted">
                    {block.first} – {block.last}
                  </span>
                  <span className="ml-3 text-xs text-muted">{fmt(block.usable)} hosts</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className={canEdit ? undefined : "hidden"}
                  disabled={busy !== null}
                  onClick={() => void add(block.cidr)}
                >
                  <Plus aria-hidden="true" />
                  {busy === block.cidr ? "Adding…" : "Add to IPAM"}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="space-y-1.5 border-t border-border px-4 py-3 text-xs leading-relaxed text-muted">
          {result && result.total > 0 ? (
            <p>
              {fmt(result.total)} free /{chosen} {result.total === 1 ? "block" : "blocks"} in{" "}
              {net.cidr}
              {result.total > result.blocks.length
                ? `, showing the ${fromEnd ? "last" : "first"} ${result.blocks.length}`
                : ""}
              .
              {result.total > result.blocks.length ? (
                <span
                  className="ml-2 inline-flex rounded border border-border bg-surface p-0.5 align-middle"
                  role="group"
                  aria-label="Which blocks to show"
                >
                  {([false, true] as const).map((end) => (
                    <button
                      key={String(end)}
                      type="button"
                      aria-pressed={fromEnd === end}
                      onClick={() => setFromEnd(end)}
                      className={cn(
                        "rounded px-2 py-0.5",
                        fromEnd === end ? "bg-accent-soft font-medium text-fg" : "hover:text-fg",
                      )}
                    >
                      {end ? "From the end" : "From the start"}
                    </button>
                  ))}
                </span>
              ) : null}
            </p>
          ) : null}
          <p>
            Space already taken by other networks is skipped, and so is any block containing an
            address that answered, answered before, or is reserved.
          </p>
          {hasOwnAddresses ? (
            <p>
              This network has scan results. Once you add a subnet inside it, it becomes a group and
              shows its subnets instead. Its own scan results are kept.
            </p>
          ) : null}
          {message ? <p className="font-medium text-up">{message}</p> : null}
          {error ? <p className="font-medium text-down">{error}</p> : null}
        </div>
      </div>
    </section>
  );
}
