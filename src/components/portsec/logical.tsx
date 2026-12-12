import { Status } from "@/components/ui/status";
import { tableHead, tableWrap, td, th } from "@/components/ui/table";
import { interfaceState, modeLabel, shortName, vlanList } from "@/components/portsec/port-state";
import type { ChannelMember, PortSecurityPort } from "@/lib/portsec/types";
import { cn } from "@/lib/utils";

/**
 * Port Inspector's logical interfaces: port-channels (members, trunk or access, VLANs) and VLAN
 * interfaces, loopbacks and tunnels (address, description, state). Shared by the table view and
 * the switch view.
 */

/** The VLANs a port carries: one access VLAN, or a trunk's allowed, native and passing VLANs. */
export function VlanSummary({ port }: { port: PortSecurityPort }) {
  if (port.mode === "access")
    return <span className="font-mono text-xs">VLAN {port.vlan || "—"}</span>;
  if (port.mode !== "trunk") return <span className="text-faint">—</span>;
  const passing =
    port.forwardingVlans && port.forwardingVlans !== port.allowedVlans
      ? port.forwardingVlans
      : null;
  return (
    <span className="flex flex-col gap-0.5 text-xs">
      <span>
        <span className="text-muted">Allowed </span>
        <span className="font-mono text-fg">{vlanList(port.allowedVlans)}</span>
      </span>
      {passing ? (
        <span title="Allowed, active on the switch and forwarding (not pruned or blocked)">
          <span className="text-muted">Passing </span>
          <span className="font-mono text-fg">{vlanList(passing)}</span>
        </span>
      ) : null}
      <span>
        <span className="text-muted">Native </span>
        <span className="font-mono text-fg">{port.nativeVlan ?? "1"}</span>
      </span>
    </span>
  );
}

export function ChannelMembers({
  members,
  onPick,
}: {
  members: ChannelMember[];
  onPick?: (name: string) => void;
}) {
  if (!members.length) return <span className="text-faint">None found</span>;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1">
      {members.map((member) => {
        const label = (
          <Status kind={member.bundled ? "up" : member.state === "Down" ? "idle" : "down"}>
            <span className="font-mono">{shortName(member.interface)}</span>
            {member.bundled ? null : (
              <span className="ml-1 text-xs text-muted">{member.state.toLowerCase()}</span>
            )}
          </Status>
        );
        return onPick ? (
          <button
            key={member.interface}
            type="button"
            onClick={() => onPick(member.interface)}
            title={`${member.interface}: ${member.state}. Show this port.`}
            className="rounded hover:bg-raised"
          >
            {label}
          </button>
        ) : (
          <span key={member.interface} title={`${member.interface}: ${member.state}`}>
            {label}
          </span>
        );
      })}
    </span>
  );
}

export function Addresses({ port }: { port: PortSecurityPort }) {
  if (!port.addresses.length) return <span className="text-faint">—</span>;
  return (
    <span className="flex flex-col gap-0.5 font-mono text-xs">
      {port.addresses.map((address) => (
        <span key={address}>{address}</span>
      ))}
    </span>
  );
}

const rowShade = (index: number) =>
  cn(
    "border-t border-border first:border-t-0 transition-colors hover:bg-accent-soft/50",
    index % 2 === 0 ? "bg-raised" : "bg-surface",
  );

export function PortChannelTable({ ports }: { ports: PortSecurityPort[] }) {
  return (
    <div className={tableWrap}>
      <table className="w-full text-left text-sm [&_td]:px-3 [&_td]:align-top [&_th]:px-3">
        <thead className={tableHead}>
          <tr>
            <th className={th}>#</th>
            <th className={th}>Interface</th>
            <th className={th}>Description</th>
            <th className={th}>Status</th>
            <th className={th}>Mode</th>
            <th className={th}>VLANs</th>
            <th className={th}>Members</th>
            <th className={th}>Protocol</th>
          </tr>
        </thead>
        <tbody>
          {ports.map((port, index) => {
            const state = interfaceState(port);
            return (
              <tr key={port.interface} className={rowShade(index + 1)}>
                <td className={`${td} tabular-nums text-muted`}>{index + 1}</td>
                <td className={`${td} whitespace-nowrap font-mono font-medium text-fg`}>
                  {port.interface}
                </td>
                <td
                  className={`${td} max-w-48 truncate text-muted`}
                  title={port.description || undefined}
                >
                  {port.description || <span className="text-faint">—</span>}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                  <span title={state.help}>
                    <Status kind={state.kind}>{state.label}</Status>
                  </span>
                </td>
                <td className={`${td} text-muted`}>{modeLabel(port)}</td>
                <td className={td}>
                  <VlanSummary port={port} />
                </td>
                <td className={td}>
                  <ChannelMembers members={port.channelMembers} />
                </td>
                <td className={`${td} whitespace-nowrap text-muted`}>
                  {port.channelProtocol ?? "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** VLAN interfaces, or loopbacks and tunnels (`vlans` false: no VLAN column). */
export function InterfaceTable({ ports, vlans }: { ports: PortSecurityPort[]; vlans: boolean }) {
  const virtual = ports.some((port) => port.virtualIps.length > 0);
  return (
    <div className={tableWrap}>
      <table className="w-full text-left text-sm [&_td]:px-3 [&_td]:align-top [&_th]:px-3">
        <thead className={tableHead}>
          <tr>
            <th className={th}>#</th>
            <th className={th}>Interface</th>
            {vlans ? <th className={th}>VLAN</th> : null}
            <th className={th}>Description</th>
            <th className={th}>IP address</th>
            {virtual ? (
              <th className={th} title="A gateway address shared with another switch (HSRP, VRRP)">
                Virtual IP
              </th>
            ) : null}
            <th className={th}>Status</th>
          </tr>
        </thead>
        <tbody>
          {ports.map((port, index) => {
            const state = interfaceState(port);
            return (
              <tr key={port.interface} className={rowShade(index + 1)}>
                <td className={`${td} tabular-nums text-muted`}>{index + 1}</td>
                <td className={`${td} whitespace-nowrap font-mono font-medium text-fg`}>
                  {port.interface}
                </td>
                {vlans ? (
                  <td className={`${td} font-mono text-xs text-muted`}>{port.vlan || "—"}</td>
                ) : null}
                <td className={`${td} text-muted`}>
                  {port.description || <span className="text-faint">—</span>}
                </td>
                <td className={td}>
                  <Addresses port={port} />
                </td>
                {virtual ? (
                  <td className={`${td} font-mono text-xs`}>
                    {port.virtualIps.length ? (
                      port.virtualIps.map((ip) => <div key={ip}>{ip}</div>)
                    ) : (
                      <span className="text-faint">—</span>
                    )}
                  </td>
                ) : null}
                <td className={`${td} whitespace-nowrap`}>
                  <span title={state.help}>
                    <Status kind={state.kind}>{state.label}</Status>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
