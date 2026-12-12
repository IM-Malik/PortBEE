import { useEffect, useState } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { CriticalSettings } from "@/components/ipam/critical-section";
import { ScanMethodsSettings } from "@/components/ipam/scan-methods-section";
import type { CriticalInfo } from "@/lib/ipam/critical";
import { getCriticalInfo, getIpamScanSettings } from "@/lib/ipam/functions";
import type { IpamNet, IpamScanSettings } from "@/lib/ipam/types";
import { useAdvanced } from "@/lib/license/use-advanced";
import { describeMethods } from "@/lib/scan/methods";

/**
 * IPAM's one Advanced settings section, in the Networks card: how scans find addresses in use
 * (a default, and networks with their own), and critical devices.
 */
export function IpamAdvanced({
  nets,
  lockedIds,
  onNets,
  onOpen,
}: {
  nets: IpamNet[];
  lockedIds: Set<string>;
  onNets: (nets: IpamNet[]) => void;
  /** Opens an address in its network. */
  onOpen: (netId: string, ip: string) => void;
}) {
  const unlocked = useAdvanced();
  const [scan, setScan] = useState<IpamScanSettings | null>(null);
  const [critical, setCritical] = useState<CriticalInfo | null>(null);

  useEffect(() => {
    if (!unlocked) return;
    void getIpamScanSettings()
      .then(setScan)
      .catch(() => undefined);
  }, [unlocked]);

  // The critical devices' state changes with every round of checks; ticking one changes `nets`.
  useEffect(() => {
    if (!unlocked) return;
    let live = true;
    const load = () =>
      void getCriticalInfo()
        .then((next) => live && setCritical(next))
        .catch(() => undefined);
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [unlocked, nets]);

  const own = nets.filter((net) => net.methods).length;
  const down = critical?.devices.filter((device) => device.status === "down").length ?? 0;
  const summary =
    scan && critical
      ? [
          `Scans: ${describeMethods(scan.methods)}${own ? ` (${own} network${own === 1 ? "" : "s"} with their own)` : ""}`,
          `${critical.devices.length} critical device${critical.devices.length === 1 ? "" : "s"}${down ? `, ${down} down` : ""}`,
        ].join(" · ")
      : undefined;

  return (
    <AdvancedSection
      className="mb-4"
      summary={summary}
      locked="Scan methods: find addresses that don't answer ping, with TCP and UDP ports or the core switches' ARP table, for every network or one at a time. Critical devices: tick Critical on an address, such as a firewall, and PortBee checks it every few minutes, with a Teams or Slack alert when it goes down, a reminder every 24 hours while it stays down, and another when it is back up."
    >
      {!scan || !critical ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="flex flex-col gap-6">
          <ScanMethodsSettings
            nets={nets}
            lockedIds={lockedIds}
            settings={scan}
            onSettings={setScan}
            onNets={onNets}
          />
          <div className="border-t border-border pt-5">
            <CriticalSettings info={critical} onInfo={setCritical} onOpen={onOpen} />
          </div>
        </div>
      )}
    </AdvancedSection>
  );
}
