import { contains, parseCidr, type Cidr } from "./cidr";
import type { IpamNet } from "./types";

export function nestAll(nets: IpamNet[]): IpamNet[] {
  return nets.map((net) => {
    const parsed = parseCidr(net.cidr);
    if ("error" in parsed) return { ...net, parentId: null };
    const parent = nets
      .filter((other) => other.id !== net.id)
      .map((other) => ({ other, cidr: parseCidr(other.cidr) }))
      .filter(
        (item): item is { other: IpamNet; cidr: Cidr } =>
          !("error" in item.cidr) && contains(item.cidr, parsed),
      )
      .sort((a, b) => b.cidr.prefix - a.cidr.prefix)[0];
    return { ...net, parentId: parent?.other.id ?? null };
  });
}
