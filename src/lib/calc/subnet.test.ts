import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addressKind, calcSubnet, ipInSubnet, parseSubnetInput, splitSubnet } from "./subnet.ts";

describe("parseSubnetInput", () => {
  it("accepts prefix, mask and wildcard forms", () => {
    assert.deepEqual(parseSubnetInput("10.1.2.3/24"), { ip: "10.1.2.3", prefix: 24 });
    assert.deepEqual(parseSubnetInput("10.1.2.3 255.255.255.0"), { ip: "10.1.2.3", prefix: 24 });
    assert.deepEqual(parseSubnetInput("10.1.2.3/255.255.255.0"), { ip: "10.1.2.3", prefix: 24 });
    assert.deepEqual(parseSubnetInput("10.1.2.3 0.0.0.255"), { ip: "10.1.2.3", prefix: 24 });
    assert.deepEqual(parseSubnetInput("  192.168.0.1   /  16 "), { ip: "192.168.0.1", prefix: 16 });
  });
  it("explains what is wrong", () => {
    for (const bad of [
      "",
      "10.1.2.3",
      "10.1.2/24",
      "10.1.2.3/33",
      "10.1.2.3 255.0.255.0",
      "300.1.1.1/24",
      "hello",
    ]) {
      assert.ok("error" in parseSubnetInput(bad), `should reject ${JSON.stringify(bad)}`);
    }
  });
});

describe("calcSubnet", () => {
  it("works out a /24", () => {
    const info = calcSubnet("10.53.31.77/24");
    assert.ok(!("error" in info));
    assert.equal(info.network, "10.53.31.0");
    assert.equal(info.broadcast, "10.53.31.255");
    assert.equal(info.firstUsable, "10.53.31.1");
    assert.equal(info.lastUsable, "10.53.31.254");
    assert.equal(info.mask, "255.255.255.0");
    assert.equal(info.wildcard, "0.0.0.255");
    assert.equal(info.total, 256);
    assert.equal(info.usable, 254);
    assert.equal(info.kind, "Private (RFC 1918)");
  });
  it("works out an uneven prefix", () => {
    const info = calcSubnet("172.20.133.200/21");
    assert.ok(!("error" in info));
    assert.equal(info.network, "172.20.128.0");
    assert.equal(info.broadcast, "172.20.135.255");
    assert.equal(info.mask, "255.255.248.0");
    assert.equal(info.usable, 2046);
  });
  it("handles /31, /32 and /0", () => {
    const p2p = calcSubnet("10.0.0.4/31");
    assert.ok(!("error" in p2p));
    assert.equal(p2p.usable, 2);
    assert.equal(p2p.firstUsable, "10.0.0.4");
    assert.equal(p2p.lastUsable, "10.0.0.5");
    const host = calcSubnet("10.0.0.9/32");
    assert.ok(!("error" in host));
    assert.equal(host.usable, 1);
    assert.equal(host.network, "10.0.0.9");
    const all = calcSubnet("1.2.3.4/0");
    assert.ok(!("error" in all));
    assert.equal(all.total, 4294967296);
    assert.equal(all.network, "0.0.0.0");
    assert.equal(all.broadcast, "255.255.255.255");
  });
  it("handles the top of the address space", () => {
    const info = calcSubnet("255.255.255.255/32");
    assert.ok(!("error" in info));
    assert.equal(info.broadcast, "255.255.255.255");
  });
});

describe("addressKind", () => {
  it("names the common ranges", () => {
    assert.equal(addressKind("172.31.255.1"), "Private (RFC 1918)");
    assert.equal(addressKind("172.32.0.1"), "Public");
    assert.equal(addressKind("100.64.1.1"), "Shared address space (CGNAT)");
    assert.equal(addressKind("169.254.3.3"), "Link-local");
    assert.equal(addressKind("127.0.0.1"), "Loopback");
    assert.equal(addressKind("239.1.1.1"), "Multicast");
    assert.equal(addressKind("8.8.8.8"), "Public");
  });
});

describe("splitSubnet", () => {
  it("cuts a /24 into four /26", () => {
    const info = calcSubnet("10.0.0.0/24");
    assert.ok(!("error" in info));
    const { pieces, total } = splitSubnet(info, 26);
    assert.equal(total, 4);
    assert.deepEqual(
      pieces.map((p) => p.cidr),
      ["10.0.0.0/26", "10.0.0.64/26", "10.0.0.128/26", "10.0.0.192/26"],
    );
    assert.equal(pieces[1].first, "10.0.0.65");
    assert.equal(pieces[1].last, "10.0.0.126");
    assert.equal(pieces[1].broadcast, "10.0.0.127");
    assert.equal(pieces[1].usable, 62);
  });
  it("caps the list but still reports the true count", () => {
    const info = calcSubnet("10.0.0.0/8");
    assert.ok(!("error" in info));
    const { pieces, total } = splitSubnet(info, 24, 10);
    assert.equal(pieces.length, 10);
    assert.equal(total, 65536);
  });
  it("refuses a split that is not smaller", () => {
    const info = calcSubnet("10.0.0.0/24");
    assert.ok(!("error" in info));
    assert.equal(splitSubnet(info, 24).total, 0);
    assert.equal(splitSubnet(info, 16).total, 0);
  });
});

describe("ipInSubnet", () => {
  it("checks membership", () => {
    const info = calcSubnet("10.0.0.0/24");
    assert.ok(!("error" in info));
    assert.equal(ipInSubnet(info, "10.0.0.255"), true);
    assert.equal(ipInSubnet(info, "10.0.1.0"), false);
    assert.deepEqual(ipInSubnet(info, "10.0.0"), { error: "Enter a valid IPv4 address." });
  });
});
