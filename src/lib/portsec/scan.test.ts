import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePortSecurity } from "./scan.server.ts";

const SAMPLE = `
Switch#show port-security
Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action
               (Count)       (Count)          (Count)
---------------------------------------------------------------------------
      Gi1/0/1              1          1                 0         Shutdown
      Gi1/0/2              3          2                 1         Restrict
---------------------------------------------------------------------------
Switch#show port-security address
Vlan    Mac Address       Type                     Ports   Remaining Age
----    -----------       ----                     -----   -------------
  10    0011.2233.4455    SecureSticky             Gi1/0/1        -
  20    aabb.ccdd.eeff    SecureDynamic            Gi1/0/2        4
  20    1122.3344.5566    SecureSticky             Gi1/0/2        -
Switch#show interfaces status
Port      Name               Status       Vlan       Duplex  Speed Type
Gi1/0/1   printer            connected    10         a-full  a-1000 10/100/1000
Gi1/0/2                      err-disabled 20         auto    auto   10/100/1000
Switch#show interfaces status err-disabled
Port      Name               Status       Reason
Gi1/0/2                      err-disabled psecure-violation
`;

describe("parsePortSecurity", () => {
  it("reads summary, sticky count, status and err-disable", () => {
    const ports = parsePortSecurity(SAMPLE);
    assert.equal(ports.filter((port) => port.secured).length, 2);
    const first = ports[0];
    assert.equal(first.interface, "GigabitEthernet1/0/1");
    assert.equal(first.maxMacs, 1);
    assert.equal(first.currentMacs, 1);
    assert.equal(first.stickyMacs, 1);
    assert.equal(first.status, "connected");
    assert.equal(first.errDisabled, false);
    assert.equal(first.macs[0]?.mac, "0011.2233.4455");
    assert.equal(first.macs[0]?.type, "sticky");

    const second = ports[1];
    assert.equal(second.maxMacs, 3);
    assert.equal(second.currentMacs, 2);
    assert.equal(second.stickyMacs, 1);
    assert.equal(second.violationCount, 1);
    assert.equal(second.errDisabled, true);
    assert.equal(second.errReason, "psecure-violation");
    assert.equal(second.status, "err-disabled");
  });

  it("tells admin down (shutdown) from down (no link), whatever the port description says", () => {
    const text = `
Switch#show port-security
Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action
---------------------------------------------------------------------------
      Gi1/0/3              1          0                 0         Shutdown
      Gi1/0/4              1          0                 0         Shutdown
      Gi1/0/5              1          1                 0         Shutdown
      Gi1/0/6              1          0                 0         Shutdown
---------------------------------------------------------------------------
Switch#show interfaces status
Port      Name               Status       Vlan       Duplex  Speed Type
Gi1/0/3   spare - disabled   disabled     10         auto    auto   10/100/1000
Gi1/0/4   connected to AP    notconnect   10         auto    auto   10/100/1000
Gi1/0/5   uplink             connected    trunk      a-full  a-1000 10/100/1000
Gi1/0/6                      inactive     99         auto    auto   10/100/1000
`;
    const status = Object.fromEntries(
      parsePortSecurity(text).map((port) => [port.interface, port.status]),
    );
    assert.deepEqual(status, {
      "GigabitEthernet1/0/3": "disabled",
      "GigabitEthernet1/0/4": "notconnect",
      "GigabitEthernet1/0/5": "connected",
      "GigabitEthernet1/0/6": "inactive",
    });
  });

  it("lists every port, marking the ones without port security, with description and VLAN", () => {
    const ports = parsePortSecurity(
      SAMPLE +
        `
Switch#show interfaces status
Port      Name               Status       Vlan       Duplex  Speed Type
Gi1/0/1   printer            connected    10         a-full a-1000 10/100/1000
Gi1/0/7   spare              disabled     1            auto   auto 10/100/1000
Gi1/0/8                      notconnect   30           auto   auto 10/100/1000
Te1/1/1   uplink to core     connected    trunk        full    10G SFP-10GBase-SR
`,
    );
    const by = Object.fromEntries(ports.map((port) => [port.interface, port]));
    assert.equal(by["GigabitEthernet1/0/1"].secured, true);
    assert.equal(by["GigabitEthernet1/0/1"].description, "printer");
    assert.equal(by["GigabitEthernet1/0/1"].vlan, "10");
    assert.equal(by["GigabitEthernet1/0/7"].secured, false);
    assert.equal(by["GigabitEthernet1/0/7"].status, "disabled");
    assert.equal(by["GigabitEthernet1/0/7"].maxMacs, 0);
    assert.equal(by["GigabitEthernet1/0/8"].description, "");
    assert.equal(by["GigabitEthernet1/0/8"].status, "notconnect");
    assert.equal(by["TenGigabitEthernet1/1/1"].vlan, "trunk");
    assert.equal(by["TenGigabitEthernet1/1/1"].description, "uplink to core");
    assert.equal(
      ports.filter((port) => port.secured).length,
      2,
      "only Gi1/0/1 and Gi1/0/2 have port security",
    );
  });
});

const CORE = `
core#show interfaces status
Port      Name               Status       Vlan       Duplex  Speed Type
Gi1/0/1   Desk 1             connected    10         a-full a-1000 10/100/1000BaseTX
Te1/1/1   To dist-1          connected    trunk        full    10G SFP-10GBase-SR
Te2/1/1   To dist-1          connected    trunk        full    10G SFP-10GBase-SR
Te2/1/2   Server uplink      suspended    trunk        full    10G SFP-10GBase-SR
Po1       To dist-1          connected    trunk      a-full  a-10G N/A
Po2       Servers            notconnect   20           auto   auto N/A
core#show interfaces description
Interface                      Status         Protocol Description
Gi1/0/1                        up             up       Desk 1
Te1/1/1                        up             up       To dist-1
Po1                            up             up       To dist-1
Po2                            down           down     Servers
Vl1                            admin down     down
Vl10                           up             up       Users
Vl20                           up             down     Servers
Lo0                            up             up       Router ID
core#show ip interface brief
Interface              IP-Address      OK? Method Status                Protocol
Vlan1                  unassigned      YES NVRAM  administratively down down
Vlan10                 10.0.10.2       YES NVRAM  up                    up
Vlan20                 10.0.20.2       YES NVRAM  up                    down
Loopback0              10.255.0.1      YES NVRAM  up                    up
core#show etherchannel summary
Flags:  D - down        P - bundled in port-channel
Group  Port-channel  Protocol    Ports
------+-------------+-----------+-----------------------------------------------
1      Po1(SU)         LACP      Te1/1/1(P)  Te2/1/1(P)
2      Po2(SD)         -         Te2/1/2(s)
                                 Te2/1/3(D)
core#show interfaces trunk

Port        Mode             Encapsulation  Status        Native vlan
Po1         on               802.1q         trunking      99

Port        Vlans allowed on trunk
Po1         10,20,30-40,
            100

Port        Vlans allowed and active in management domain
Po1         10,20,30,100

Port        Vlans in spanning tree forwarding state and not pruned
Po1         10,20
core#show running-config | include ^interface|switchport|^ ip address|^ description|^ shutdown|channel-group|^ standby|^ vrrp
interface Port-channel1
 description To dist-1
 switchport trunk native vlan 99
 switchport trunk allowed vlan 10,20,30-40
 switchport trunk allowed vlan add 100
 switchport mode trunk
interface Port-channel2
 description Servers
 switchport access vlan 20
 switchport mode access
interface TenGigabitEthernet2/1/2
 channel-group 2 mode on
interface Vlan1
 no ip address
 shutdown
interface Vlan10
 description Users
 ip address 10.0.10.2 255.255.255.0
 ip address 10.0.11.2 255.255.255.0 secondary
 standby 10 ip 10.0.10.1
interface Vlan20
 description Servers
 ip address 10.0.20.2 255.255.254.0
 vrrp 20 ip 10.0.20.1
interface Loopback0
 ip address 10.255.0.1 255.255.255.255
core#
`;

describe("logical interfaces", () => {
  const ports = parsePortSecurity(CORE);
  const byName = (name: string) => ports.find((port) => port.interface === name)!;

  it("lists port-channels with their members, mode and VLANs", () => {
    const po1 = byName("Port-channel1");
    assert.equal(po1.kind, "port-channel");
    assert.equal(po1.status, "connected");
    assert.equal(po1.mode, "trunk");
    assert.equal(po1.nativeVlan, "99");
    assert.equal(po1.allowedVlans, "10,20,30-40,100");
    assert.equal(po1.forwardingVlans, "10,20");
    assert.equal(po1.channelProtocol, "LACP");
    assert.deepEqual(po1.channelMembers, [
      { interface: "TenGigabitEthernet1/1/1", state: "Bundled", bundled: true },
      { interface: "TenGigabitEthernet2/1/1", state: "Bundled", bundled: true },
    ]);
    const po2 = byName("Port-channel2");
    assert.equal(po2.mode, "access");
    assert.equal(po2.vlan, "20");
    assert.equal(po2.channelProtocol, "On (static)");
    assert.deepEqual(
      po2.channelMembers.map((member) => [member.interface, member.state]),
      [
        ["TenGigabitEthernet2/1/2", "Suspended"],
        ["TenGigabitEthernet2/1/3", "Down"],
      ],
    );
    assert.equal(byName("TenGigabitEthernet1/1/1").channelGroup, "Port-channel1");
    assert.equal(byName("TenGigabitEthernet1/1/1").kind, "physical");
  });

  it("adds VLAN interfaces with their gateway address, description and state", () => {
    const vlan10 = byName("Vlan10");
    assert.equal(vlan10.kind, "vlan");
    assert.equal(vlan10.vlan, "10");
    assert.equal(vlan10.description, "Users");
    assert.equal(vlan10.status, "connected");
    assert.deepEqual(vlan10.addresses, ["10.0.10.2/24", "10.0.11.2/24 (secondary)"]);
    assert.deepEqual(vlan10.virtualIps, ["10.0.10.1 (HSRP 10)"]);
    const vlan20 = byName("Vlan20");
    assert.equal(vlan20.status, "notconnect", "up but line protocol down");
    assert.equal(vlan20.lineProtocol, "down");
    assert.deepEqual(vlan20.addresses, ["10.0.20.2/23"]);
    assert.deepEqual(vlan20.virtualIps, ["10.0.20.1 (VRRP 20)"]);
    assert.equal(byName("Vlan1").status, "disabled");
    assert.equal(byName("Loopback0").kind, "logical");
    assert.deepEqual(byName("Loopback0").addresses, ["10.255.0.1/32"]);
  });

  it("puts front ports first, then port-channels, VLAN interfaces and the rest", () => {
    assert.deepEqual(
      [...new Set(ports.map((port) => port.kind))],
      ["physical", "port-channel", "vlan", "logical"],
    );
  });

  it("without the running config, still reads addresses and trunks from the show commands", () => {
    const noConfig = parsePortSecurity(CORE.split("core#show running-config")[0]);
    const vlan10 = noConfig.find((port) => port.interface === "Vlan10")!;
    assert.deepEqual(vlan10.addresses, ["10.0.10.2"]);
    assert.equal(
      noConfig.find((port) => port.interface === "Port-channel1")!.allowedVlans,
      "10,20,30-40,100",
    );
  });
});
