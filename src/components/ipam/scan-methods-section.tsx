import { useState } from "react";
import { ScanMethodsEditor } from "@/components/scan-methods";
import { selectClass } from "@/components/ipam/styles";
import { Button } from "@/components/ui/button";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { friendlyError } from "@/lib/errors";
import { canScan, parseCidr } from "@/lib/ipam/cidr";
import { saveIpamDefaultMethods, setIpamNetMethods } from "@/lib/ipam/functions";
import type { IpamNet, IpamScanSettings } from "@/lib/ipam/types";
import { cleanMethods, describeMethods, sameMethods, type ScanMethods } from "@/lib/scan/methods";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";

/** Networks that are scanned: no smaller subnets inside, and small enough to ping. */
function scannableNets(nets: IpamNet[], lockedIds: Set<string>): IpamNet[] {
  return nets.filter((net) => {
    if (lockedIds.has(net.id) || nets.some((row) => row.parentId === net.id)) return false;
    const cidr = parseCidr(net.cidr);
    return !("error" in cidr) && canScan(cidr);
  });
}

function addressesIn(net: IpamNet | undefined): number {
  if (!net) return 254;
  const cidr = parseCidr(net.cidr);
  return "error" in cidr ? 254 : cidr.usable;
}

const label = (net: IpamNet) => `${net.cidr}${net.name ? ` · ${net.name}` : ""}`;

/**
 * IPAM → Advanced settings → Scan methods: how scans find addresses in use. One default for every
 * network, and networks picked from the list can have their own (for example a server VLAN where
 * ping is blocked: TCP 443 only). Scheduled scans use the same methods.
 */
export function ScanMethodsSettings({
  nets,
  lockedIds,
  settings,
  onSettings,
  onNets,
}: {
  nets: IpamNet[];
  lockedIds: Set<string>;
  settings: IpamScanSettings;
  onSettings: (next: IpamScanSettings) => void;
  onNets: (nets: IpamNet[]) => void;
}) {
  const canEdit = useCan("ipam", "manage");
  const [defaultDraft, setDefaultDraft] = useState<ScanMethods>(settings.methods);
  /** The network whose own methods are being set, and the draft. */
  const [editing, setEditing] = useState<{ id: string; draft: ScanMethods } | null>(null);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const scannable = scannableNets(nets, lockedIds);
  const own = scannable.filter((net) => net.methods);
  const without = scannable.filter((net) => !net.methods);
  const editingNet = editing ? nets.find((net) => net.id === editing.id) : undefined;
  const defaultChanged = !sameMethods(settings.methods, defaultDraft);

  async function act(work: () => Promise<void>, done: string) {
    setBusy(true);
    setNote(null);
    try {
      await work();
      setNote({ ok: true, text: done });
    } catch (err) {
      setNote({ ok: false, text: friendlyError(err, "Could not save the scan methods.") });
    } finally {
      setBusy(false);
    }
  }

  function startOwn(id: string) {
    const net = nets.find((row) => row.id === id);
    if (!net) return;
    setNote(null);
    setEditing({ id, draft: net.methods ? cleanMethods(net.methods) : settings.methods });
  }

  const status = note ? (
    <span className={cn("text-xs", note.ok ? "text-up" : "text-down")}>{note.text}</span>
  ) : null;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-[13px] font-medium text-fg">Scan methods</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">
          How scans find addresses in use, by hand and on a schedule. Every network uses the default
          below, unless you give it its own methods.
        </p>
      </div>

      {editing && editingNet ? (
        <div className="flex flex-col gap-3 rounded-md border border-accent/50 bg-accent-soft/30 p-3">
          <p className="text-sm font-medium text-fg">
            Own methods for <span className="font-mono">{label(editingNet)}</span>
          </p>
          <ScanMethodsEditor
            value={editing.draft}
            onChange={(draft) => setEditing({ ...editing, draft })}
            addresses={addressesIn(editingNet)}
            core={settings.core}
            disabled={!canEdit || busy}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={
                busy ||
                (editingNet.methods
                  ? sameMethods(cleanMethods(editingNet.methods), editing.draft)
                  : false)
              }
              onClick={() =>
                void act(
                  async () => {
                    onNets(
                      await setIpamNetMethods({
                        data: { id: editing.id, methods: editing.draft },
                      }),
                    );
                    setEditing(null);
                    setPicked("");
                  },
                  `Saved: ${editingNet.cidr} is scanned with ${describeMethods(editing.draft)}.`,
                )
              }
            >
              Save for this network
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                setPicked("");
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3">
            <p className="text-sm font-medium text-fg">Default for every network</p>
            <ScanMethodsEditor
              value={defaultDraft}
              onChange={setDefaultDraft}
              addresses={254}
              core={settings.core}
              disabled={!canEdit || busy}
            />
            {canEdit ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !defaultChanged}
                  onClick={() =>
                    void act(
                      async () => {
                        const next = await saveIpamDefaultMethods({ data: defaultDraft });
                        onSettings(next);
                        setDefaultDraft(next.methods);
                      },
                      `Saved: networks without their own methods are scanned with ${describeMethods(defaultDraft)}.`,
                    )
                  }
                >
                  Save the default
                </Button>
                {status}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-fg">Networks with their own methods</p>
            {own.length === 0 ? (
              <p className="text-xs text-muted">None yet: every network uses the default.</p>
            ) : (
              <div className={tableWrap}>
                <table className="w-full text-left text-sm">
                  <thead className={tableHead}>
                    <tr>
                      <th className={th}>Network</th>
                      <th className={th}>Methods</th>
                      {canEdit ? <th className={th} aria-label="Actions" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {own.map((net) => (
                      <tr key={net.id} className={tr}>
                        <td className={cn(td, "font-mono text-[13px] text-fg")}>
                          {net.cidr}
                          {net.name ? (
                            <span className="block font-sans text-xs text-muted">{net.name}</span>
                          ) : null}
                        </td>
                        <td className={cn(td, "text-fg")}>
                          {describeMethods(cleanMethods(net.methods))}
                        </td>
                        {canEdit ? (
                          <td className={cn(td, "whitespace-nowrap text-right")}>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => startOwn(net.id)}
                            >
                              Edit
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() =>
                                void act(async () => {
                                  onNets(
                                    await setIpamNetMethods({
                                      data: { id: net.id, methods: null },
                                    }),
                                  );
                                }, `Saved: ${net.cidr} uses the default again.`)
                              }
                            >
                              Use the default
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {canEdit && without.length ? (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={picked}
                  onChange={(event) => setPicked(event.target.value)}
                  className={cn(selectClass, "w-auto min-w-56")}
                  aria-label="Network to give its own methods"
                  disabled={busy}
                >
                  <option value="">Choose a network</option>
                  {without.map((net) => (
                    <option key={net.id} value={net.id}>
                      {label(net)}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy || !picked}
                  whyDisabled={!busy && !picked && "Choose a network first."}
                  onClick={() => startOwn(picked)}
                >
                  Give it its own methods
                </Button>
              </div>
            ) : null}
            {!canEdit ? (
              <p className="text-xs text-muted">An IPAM admin can change these.</p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
