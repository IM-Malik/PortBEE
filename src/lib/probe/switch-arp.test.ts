import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseArp } from "./switch-arp.server.ts";

describe("parseArp", () => {
  it("reads Cisco ARP lines", () => {
    const text = `
Protocol  Address          Age (min)  Hardware Addr   Type   Interface
Internet  10.3.20.1               -   0011.2233.4455  ARPA   Vlan20
Internet  10.3.21.50             4   aabb.ccdd.eeff  ARPA   Vlan21
Internet  10.3.21.9               0   Incomplete      ARPA
`;
    const map = parseArp(text);
    assert.equal(map.get("10.3.20.1"), "00:11:22:33:44:55");
    assert.equal(map.get("10.3.21.50"), "aa:bb:cc:dd:ee:ff");
    assert.equal(map.has("10.3.21.9"), false);
  });
});
