#!/usr/bin/env node
/**
 * A pretend Cisco switch, FortiGate or Aruba controller over SSH, for testing backups without
 * real hardware.
 *
 *   node scripts/fake-switch.mjs [port] [extra-config-file]
 *   FAKE_FLAVOR=fortigate node scripts/fake-switch.mjs 2224
 *
 * Logins: backup / backup-pass (privileged, prompt "#"), lowpriv / lowpriv-pass (prompt ">",
 * cannot show the running config). Lines in the optional extra-config file are added to the
 * config each time it is shown, so a test can make the config change.
 */
import { readFileSync } from "node:fs";
import ssh2 from "ssh2";

const { Server, utils } = ssh2;

/**
 * ssh2 now and then generates an ed25519 key it can't read back ("Malformed OpenSSH private key"),
 * which made the tests fail at random. Keep only a key that parses.
 */
function usableKeyPair() {
  for (;;) {
    const pair = utils.generateKeyPairSync("ed25519");
    if (
      !(utils.parseKey(pair.private) instanceof Error) &&
      !(utils.parseKey(pair.public) instanceof Error)
    )
      return pair;
  }
}

/** @type {string | null} */
let sharedHostKey = null;

/**
 * `authDelayMs` (or FAKE_AUTH_DELAY_MS): wait this long before accepting a password, like a switch
 * that asks RADIUS or TACACS+ first and falls back to its local user.
 * @param {{ port?: number, host?: string, hostname?: string, extraFile?: string | null, flavor?: "cisco" | "fortigate" | "aruba-wlc", authDelayMs?: number }} [options]
 * @returns {Promise<import("ssh2").Server>}
 */
export function startFakeSwitch({
  port = 2222,
  host = "127.0.0.1",
  hostname = "core-1",
  extraFile = null,
  flavor = "cisco",
  authDelayMs = Number(process.env.FAKE_AUTH_DELAY_MS) || 0,
} = {}) {
  // One key for every fake switch in a run, as a real switch keeps its key: PortBee remembers a
  // device's key and refuses a different one (src/lib/ssh/host-keys.server.ts).
  sharedHostKey ??= usableKeyPair().private;
  const hostKey = sharedHostKey;
  /** @type {Record<string, { pass: string, priv: boolean }>} */
  const users = {
    backup: { pass: "backup-pass", priv: true },
    lowpriv: { pass: "lowpriv-pass", priv: false },
  };

  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    let priv = false;
    client.on("authentication", (ctx) => {
      const user = users[ctx.username];
      if (ctx.method === "password" && user && ctx.password === user.pass) {
        priv = user.priv;
        if (authDelayMs) setTimeout(() => ctx.accept(), authDelayMs);
        else ctx.accept();
      } else ctx.reject(["password"]);
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("pty", (ok) => ok?.());
        session.on("shell", (acceptShell) => {
          const stream = acceptShell();
          let enabled = priv;
          const prompt = () =>
            flavor === "fortigate"
              ? `${hostname} # `
              : flavor === "aruba-wlc"
                ? `(${hostname}) ${enabled ? "#" : ">"}`
                : `${hostname}${priv ? "#" : ">"}`;
          let buffer = "";
          let paging = true;
          /** FortiOS-style pager: lines still to show, and whether it waits for a key. */
          let pages = /** @type {string[]} */ ([]);
          let waiting = false;
          stream.write(`\r\n${prompt()}`);
          const showPage = () => {
            const chunk = pages.splice(0, 20);
            stream.write(`${chunk.join("\r\n")}\r\n`);
            if (pages.length) {
              waiting = true;
              stream.write("--More-- ");
            } else {
              waiting = false;
              stream.write(prompt());
            }
          };
          const handle = () => {
            let index;
            while (!waiting && (index = buffer.indexOf("\n")) >= 0) {
              const line = buffer.slice(0, index).replace(/\r$/, "").trim();
              buffer = buffer.slice(index + 1);
              stream.write(`${line}\r\n`);
              if (line === "exit" || line === "logout") {
                // ArubaOS: "exit" in enable mode drops to user mode first.
                if (flavor === "aruba-wlc" && enabled) {
                  enabled = false;
                  stream.write(prompt());
                  continue;
                }
                stream.exit(0);
                stream.end();
                return;
              }
              if (flavor === "aruba-wlc" && line === "no paging") paging = false;
              const reply =
                flavor === "fortigate"
                  ? answerFortigate(line, priv, hostname, extraFile)
                  : flavor === "aruba-wlc"
                    ? answerAruba(line, enabled, hostname, extraFile)
                    : answer(line, priv, hostname, extraFile);
              const lines = reply ? reply.split("\n") : [];
              // FortiOS always pages; ArubaOS pages until "no paging". Both stop at 20 lines.
              if (
                (flavor === "fortigate" || (flavor === "aruba-wlc" && paging)) &&
                lines.length > 20
              ) {
                pages = lines;
                showPage();
                continue;
              }
              if (reply) stream.write(`${reply.replace(/\n/g, "\r\n")}\r\n`);
              stream.write(prompt());
            }
          };
          stream.on("data", (/** @type {Buffer} */ data) => {
            let text = data.toString();
            if (waiting) {
              // The pager takes the next key. Space shows more; any other key ends the output, and
              // that key is gone, exactly like a real device: typing ahead while paged loses input.
              const key = text[0];
              text = text.slice(1);
              stream.write("\r         \r");
              if (key === " ") showPage();
              else {
                pages = [];
                waiting = false;
                stream.write(prompt());
              }
            }
            buffer += text;
            handle();
          });
        });
      });
    });
    client.on("error", () => undefined);
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

/** @param {string | null} extraFile */
function extraLines(extraFile) {
  try {
    const extra = extraFile ? readFileSync(extraFile, "utf8").trim() : "";
    return extra ? extra.split("\n") : [];
  } catch {
    return [];
  }
}

const random = () => Math.random().toString(36).slice(2, 12);

/**
 * Answers like a FortiGate 60F on FortiOS 7.2. "show" includes the version header lines and
 * password hashes that change every time, like the real thing.
 * @param {string} line @param {boolean} priv @param {string} hostname @param {string | null} extraFile
 */
function answerFortigate(line, priv, hostname, extraFile) {
  const cmd = line.toLowerCase().replace(/\s+/g, " ").trim();
  if (!cmd) return "";
  const now = new Date();
  if (cmd === "show" || cmd === "show full-configuration") {
    if (!priv) return "Command fail. Return code -37";
    const interfaces = [];
    for (let n = 1; n <= 6; n++) {
      interfaces.push(
        `    edit "internal${n}"`,
        `        set vdom "root"`,
        `        set ip 10.${n}.0.1 255.255.255.0`,
        `        set allowaccess ping https ssh`,
        `        set alias "LAN ${n}"`,
        `    next`,
      );
    }
    return [
      `#config-version=FGT60F-7.2.8-FW-build1639-240313:opmode=0:vdom=0:user=backup`,
      `#conf_file_ver=${Math.floor(Math.random() * 1e12)}`,
      `#buildno=1639`,
      `#global_vdom=1`,
      `config system global`,
      `    set alias "${hostname}"`,
      `    set hostname "${hostname}"`,
      `    set timezone 52`,
      `end`,
      `config system admin`,
      `    edit "admin"`,
      `        set accprofile "super_admin"`,
      `        set vdom "root"`,
      `        set password ENC SH2${random()}${random()}`,
      `    next`,
      `end`,
      `config system interface`,
      ...interfaces,
      `end`,
      `config firewall policy`,
      `    edit 1`,
      `        set name "LAN to WAN"`,
      `        set srcintf "internal1"`,
      `        set dstintf "wan1"`,
      `        set action accept`,
      ...extraLines(extraFile).map((text) => `        ${text.trim()}`),
      `    next`,
      `end`,
    ].join("\n");
  }
  if (cmd === "get system status") {
    return `Version: FortiGate-60F v7.2.8,build1639,240313 (GA.M)\nSerial-Number: FGT60FTK2309TEST\nHostname: ${hostname}\nOperation Mode: NAT\nSystem time: ${now.toUTCString()}`;
  }
  if (cmd === "get system performance status")
    return `CPU states: ${now.getUTCSeconds() % 9}% user 0% system\nMemory: 1903460k total, 50% used\nUptime: 12 days, ${now.getUTCMinutes()} minutes`;
  if (cmd === "get system interface physical")
    return `== [onboard]\n        ==[wan1]\n                mode: static\n                ip: 203.0.113.2 255.255.255.0\n                status: up\n                speed: 1000Mbps (Duplex: full)`;
  if (cmd === "get router info routing-table all")
    return `Routing table for VRF=0\nS*      0.0.0.0/0 [10/0] via 203.0.113.1, wan1, [1/0]\nC       10.1.0.0/24 is directly connected, internal1`;
  if (cmd === "get system arp")
    return `Address           Age(min)   Hardware Addr      Interface\n10.1.0.20         0          00:11:22:33:44:55 internal1`;
  if (cmd === "get system ha status")
    return "HA Health Status: OK\nModel: FortiGate-60F\nMode: Standalone";
  return `Command fail. Return code -61`;
}

/**
 * Answers like an Aruba 7010 controller on ArubaOS 8.
 * @param {string} line @param {boolean} enabled @param {string} hostname @param {string | null} extraFile
 */
function answerAruba(line, enabled, hostname, extraFile) {
  const cmd = line.toLowerCase().replace(/\s+/g, " ").trim();
  if (!cmd || cmd === "no paging") return "";
  const now = new Date();
  if (cmd === "show running-config") {
    if (!enabled) return "% Parse error";
    const vaps = [];
    for (let n = 1; n <= 8; n++)
      vaps.push(
        `wlan virtual-ap "corp-${n}"`,
        `   aaa-profile "corp-aaa"`,
        `   ssid-profile "corp-ssid"`,
        `   vlan ${100 + n}`,
        `!`,
      );
    return [
      "Building Configuration...",
      "version 8.10",
      'hostname "' + hostname + '"',
      "clock timezone Riyadh 3 0",
      "vlan 101",
      "interface gigabitethernet 0/0/0",
      "   switchport mode trunk",
      "!",
      ...vaps,
      ...extraLines(extraFile),
      "end",
    ].join("\n");
  }
  if (cmd === "show clock") return now.toUTCString();
  if (cmd === "show version")
    return `Aruba Operating System Software.\nArubaOS (MODEL: Aruba7010), Version 8.10.0.10\nSwitch uptime is 3 days ${now.getUTCMinutes()} minutes`;
  if (cmd === "show ap database long")
    return "AP Database\n-----------\nName      Group  AP Type  IP Address  Status\nap-lobby  corp   535      10.5.0.11   Up 3d:1h";
  if (cmd.startsWith("show ")) return `${cmd.slice(5)}\n----\n(no entries)`;
  return "% Parse error";
}

const INVALID = "                ^\n% Invalid input detected at '^' marker.";

/**
 * Answers a command the way a Catalyst does, including short forms ("sh run", "sh ip int br").
 * @param {string} line
 * @param {boolean} priv
 * @param {string} hostname
 * @param {string | null} extraFile
 * @returns {string}
 */
function answer(line, priv, hostname, extraFile) {
  const cmd = line.toLowerCase().replace(/\s+/g, " ").trim();
  if (!cmd || /^terminal length \d+$/.test(cmd)) return "";
  const is = (/** @type {RegExp} */ re) => re.test(cmd);
  const now = new Date();

  // "show running-config | include ^interface|switchport": the config, only the matching lines.
  const piped = line.match(/^\s*sh\S*\s+run\S*\s*\|\s*(?:include|i|inc)\s+(.+)$/i);
  if (piped) {
    const full = answer("show running-config", priv, hostname, extraFile);
    if (full === INVALID) return INVALID;
    let re;
    try {
      re = new RegExp(piped[1].trim());
    } catch {
      return INVALID;
    }
    return full
      .split("\n")
      .filter((/** @type {string} */ text) => re.test(text))
      .join("\n");
  }
  if (is(/^sh(o|ow)? run(n|ni|nin|ning|ning-c\S*)?$/)) {
    if (!priv) return INVALID;
    let extra;
    try {
      extra = extraFile ? readFileSync(extraFile, "utf8").trim() : "";
    } catch {
      extra = "";
    }
    return [
      "Building configuration...",
      "",
      `Current configuration : ${4000 + extra.length} bytes`,
      "!",
      `! Last configuration change at ${now.toUTCString()}`,
      "!",
      "version 15.2",
      `hostname ${hostname}`,
      "!",
      "interface GigabitEthernet1/0/1",
      " description Uplink to core",
      " switchport mode trunk",
      "!",
      "interface GigabitEthernet1/0/2",
      " description Lobby camera",
      " switchport access vlan 20",
      " switchport port-security",
      ...(extra ? extra.split("\n") : []),
      "!",
      ...LOGICAL_CONFIG(Number(process.env.FAKE_STACK ?? 0) > 1),
      "end",
    ].join("\n");
  }
  if (is(/^sh(o|ow)? clo(c|ck)?$/))
    return `*${now.toISOString().slice(11, 23)} UTC ${now.toDateString()}`;
  if (is(/^sh(o|ow)? ver(s|si|sio|sion)?$/)) {
    return `Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E8\n${hostname} uptime is 12 weeks, 3 days, ${now.getUTCMinutes()} minutes\nSystem image file is "flash:c2960x-universalk9-mz.152-7.E8.bin"\nModel number                    : WS-C2960X-48FPD-L\nSystem serial number            : FOC1234X0AB`;
  }
  if (is(/^sh(o|ow)? inv(e|en|ent|ento|entor|entory)?$/)) {
    return 'NAME: "1", DESCR: "WS-C2960X-48FPD-L"\nPID: WS-C2960X-48FPD-L , VID: V05  , SN: FOC1234X0AB';
  }
  if (is(/^sh(o|ow)? env\S* all$/))
    return `FAN is OK\nSYSTEM TEMPERATURE is OK\nInlet Temperature Value: ${30 + (now.getUTCSeconds() % 4)} Degree Celsius\nPOWER SUPPLY 1 is OK`;
  if (is(/^sh(o|ow)? ip int(e\S*)? br(i\S*)?$/)) {
    return "Interface              IP-Address      OK? Method Status                Protocol\nVlan1                  10.9.0.1        YES NVRAM  up                    up\nVlan10                 10.10.0.2       YES NVRAM  up                    up\nVlan20                 10.20.0.2       YES NVRAM  up                    up\nVlan30                 10.30.0.2       YES NVRAM  up                    down\nVlan99                 unassigned      YES NVRAM  administratively down down\nLoopback0              10.255.0.1      YES NVRAM  up                    up\nGigabitEthernet1/0/1   unassigned      YES unset  up                    up\nGigabitEthernet1/0/2   unassigned      YES unset  up                    up\nPort-channel1          unassigned      YES unset  up                    up";
  }
  // FAKE_STACK=2 (or 3): a stack of 24-port members with 4 SFP uplinks each, for the switch diagram.
  const stack = Number(process.env.FAKE_STACK ?? 0);
  if (stack > 1 && is(/^sh(o|ow)? swi(t|tc|tch)?$/)) return stackTable(stack);
  if (stack > 1 && is(/^sh(o|ow)? int(e\S*)? stat(u|us)?$/)) return stackStatus(stack);
  if (is(/^sh(o|ow)? int(e\S*)? stat(u|us)?$/)) {
    return [
      "Port      Name               Status       Vlan       Duplex  Speed Type",
      "Gi1/0/1   Uplink to core     connected    trunk      a-full a-1000 10/100/1000BaseTX",
      "Gi1/0/2   Lobby camera       connected    20         a-full  a-100 10/100/1000BaseTX",
      "Gi1/0/3   spare              disabled     20           auto   auto 10/100/1000BaseTX",
      "Gi1/0/4   connected to AP    notconnect   20           auto   auto 10/100/1000BaseTX",
      "Gi1/0/5   printer            err-disabled 20           auto   auto 10/100/1000BaseTX",
      "Po1       To dist-sw-01      connected    trunk      a-full a-1000 N/A",
    ].join("\n");
  }
  // Port security, for the Port security page.
  if (is(/^sh(o|ow)? int(e\S*)? stat(u|us)? err-disabled$/)) {
    return "Port      Name               Status       Reason               Err-disabled Vlans\nGi1/0/5   printer            err-disabled psecure-violation";
  }
  if (is(/^sh(o|ow)? port-security$/)) {
    return [
      "Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action",
      "                (Count)       (Count)          (Count)",
      "---------------------------------------------------------------------------",
      "      Gi1/0/2              1          1                 0         Shutdown",
      "      Gi1/0/3              1          0                 0         Shutdown",
      "      Gi1/0/4              2          0                 0         Restrict",
      "      Gi1/0/5              1          1                 3         Shutdown",
      "---------------------------------------------------------------------------",
    ].join("\n");
  }
  if (is(/^sh(o|ow)? port-security address$/)) {
    return "Vlan    Mac Address       Type                     Ports   Remaining Age\n----    -----------       ----                     -----   -------------\n  20    0011.2233.4455    SecureSticky             Gi1/0/2        -\n  20    aabb.ccdd.eeff    SecureSticky             Gi1/0/5        -";
  }
  if (is(/^sh(o|ow)? int(e\S*)? desc(r\S*)?$/)) {
    return [
      "Interface                      Status         Protocol Description",
      "Gi1/0/1                        up             up       Uplink to core",
      "Gi1/0/2                        up             up       Lobby camera",
      "Po1                            up             up       To dist-sw-01",
      "Vl1                            up             up       Management",
      "Vl10                           up             up       Users",
      "Vl20                           up             up       Servers",
      "Vl30                           up             down     Guests",
      "Vl99                           admin down     down     Old lab",
      "Lo0                            up             up       Router ID",
    ].join("\n");
  }
  if (is(/^sh(o|ow)? ether\S* summ\S*$/)) {
    const stacked = Number(process.env.FAKE_STACK ?? 0) > 1;
    return [
      "Flags:  D - down        P - bundled in port-channel",
      "        I - stand-alone s - suspended",
      "Number of channel-groups in use: 1",
      "Group  Port-channel  Protocol    Ports",
      "------+-------------+-----------+-----------------------------------------------",
      stacked
        ? "1      Po1(SU)         LACP        Te1/1/1(P)  Te2/1/1(P)  Te2/1/2(D)"
        : "1      Po1(SU)         LACP        Gi1/0/1(P)",
    ].join("\n");
  }
  if (is(/^sh(o|ow)? int(e\S*)? trunk$/)) {
    return [
      "",
      "Port        Mode             Encapsulation  Status        Native vlan",
      "Po1         on               802.1q         trunking      99",
      "",
      "Port        Vlans allowed on trunk",
      "Po1         10,20,30,40-45,",
      "            100",
      "",
      "Port        Vlans allowed and active in management domain",
      "Po1         10,20,30,100",
      "",
      "Port        Vlans in spanning tree forwarding state and not pruned",
      "Po1         10,20,30",
    ].join("\n");
  }
  if (is(/^sh(o|ow)? cdp nei(g\S*)? det(a\S*)?$/)) {
    return "-------------------------\nDevice ID: core-sw.corp.local\nEntry address(es): \n  IP address: 10.9.0.254\nPlatform: cisco WS-C3850-24T,  Capabilities: Switch IGMP \nInterface: GigabitEthernet1/0/1,  Port ID (outgoing port): GigabitEthernet1/0/24";
  }
  if (is(/^sh(o|ow)? log(g|gi|gin|ging)?$/)) {
    return `Syslog logging: enabled\nLog Buffer (4096 bytes):\n*${now.toUTCString()}: %LINK-3-UPDOWN: Interface GigabitEthernet1/0/2, changed state to up\n*${now.toUTCString()}: %SYS-5-CONFIG_I: Configured from console by admin`;
  }
  return INVALID;
}

/** @param {number} count */
function stackTable(count) {
  const rows = [
    "Switch/Stack Mac Address : 0011.2233.4400 - Local Mac Address",
    "                                             H/W   Current",
    "Switch#   Role    Mac Address     Priority Version  State",
    "------------------------------------------------------------",
  ];
  for (let member = 1; member <= count; member++) {
    rows.push(
      `${member === 1 ? "*" : " "}${member}       ${member === 1 ? "Active " : member === 2 ? "Standby" : "Member "}   0011.2233.44${String(member).padStart(2, "0")}     ${16 - member}      V02      Ready`,
    );
  }
  return rows.join("\n");
}

/** @param {number} count */
function stackStatus(count) {
  const names = ["Desk", "Printer", "AP", "Camera", "Phone", "Spare"];
  const rows = ["Port      Name               Status       Vlan       Duplex  Speed Type"];
  const pad = (/** @type {string} */ text, /** @type {number} */ width) =>
    text.padEnd(width).slice(0, width);
  for (let member = 1; member <= count; member++) {
    for (let port = 1; port <= 24; port++) {
      const first = /** @type {Record<number, [string, string, string]>} */ ({
        1: ["Uplink to core", "connected", "trunk"],
        2: ["Lobby camera", "connected", "20"],
        3: ["spare", "disabled", "20"],
        4: ["connected to AP", "notconnect", "20"],
        5: ["printer", "err-disabled", "20"],
      });
      const [name, state, vlan] =
        member === 1 && first[port]
          ? first[port]
          : [
              `${names[(port + member) % names.length]} ${member}-${port}`,
              port % 11 === 0
                ? "disabled"
                : port % 4 === 0 || port % 7 === 0
                  ? "notconnect"
                  : port === 17 && member === 2
                    ? "err-disabled"
                    : port === 23
                      ? "inactive"
                      : "connected",
              port % 9 === 0 ? "trunk" : String(10 + (port % 3) * 10),
            ];
      rows.push(
        `${pad(`Gi${member}/0/${port}`, 10)}${pad(name, 19)}${pad(state, 13)}${pad(vlan, 11)}a-full a-1000 10/100/1000BaseTX`,
      );
    }
    for (let port = 1; port <= 4; port++) {
      const state = port === 1 ? "connected" : port === 2 ? "notconnect" : "sfpAbsent";
      rows.push(
        `${pad(`Te${member}/1/${port}`, 10)}${pad(port === 1 ? `Stack uplink ${member}` : "", 19)}${pad(state, 13)}${pad(port === 1 ? "trunk" : "1", 11)}  full   10G SFP-10GBase-SR`,
      );
    }
  }
  rows.push("Po1       To dist-sw-01      connected    trunk      a-full   a-10G N/A");
  return rows.join("\n");
}

/** Port-channel 1 and VLAN interfaces with gateway addresses, for Port Inspector. @param {boolean} stacked */
function LOGICAL_CONFIG(stacked) {
  const members = stacked
    ? ["TenGigabitEthernet1/1/1", "TenGigabitEthernet2/1/1"]
    : ["GigabitEthernet1/0/1"];
  return [
    "interface Port-channel1",
    " description To dist-sw-01",
    " switchport trunk native vlan 99",
    " switchport trunk allowed vlan 10,20,30,40-45",
    " switchport trunk allowed vlan add 100",
    " switchport mode trunk",
    "!",
    ...members.flatMap((name) => [`interface ${name}`, " channel-group 1 mode active", "!"]),
    "interface Vlan1",
    " description Management",
    " ip address 10.9.0.1 255.255.255.0",
    "!",
    "interface Vlan10",
    " description Users",
    " ip address 10.10.0.2 255.255.255.0",
    " standby 10 ip 10.10.0.1",
    "!",
    "interface Vlan20",
    " description Servers",
    " ip address 10.20.0.2 255.255.255.0",
    " standby 20 ip 10.20.0.1",
    "!",
    "interface Vlan30",
    " description Guests",
    " ip address 10.30.0.2 255.255.254.0",
    "!",
    "interface Vlan99",
    " description Old lab",
    " no ip address",
    " shutdown",
    "!",
    "interface Loopback0",
    " description Router ID",
    " ip address 10.255.0.1 255.255.255.255",
    "!",
  ];
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "")) {
  const port = Number(process.argv[2] ?? 2222);
  const flavor = /** @type {"cisco" | "fortigate" | "aruba-wlc"} */ (
    process.env.FAKE_FLAVOR ?? "cisco"
  );
  await startFakeSwitch({
    port,
    host: process.env.FAKE_HOST ?? "127.0.0.1",
    extraFile: process.argv[3] ?? null,
    flavor,
    hostname: process.env.FAKE_NAME ?? "core-1",
  });
  console.log(`Fake ${flavor} listening on 127.0.0.1:${port}`);
}
