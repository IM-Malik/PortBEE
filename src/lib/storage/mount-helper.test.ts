import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// scripts/install/portbee-mount: the only thing PortBee may run as root (install.sh --allow-mount).
// These check what it refuses; nothing here gets as far as mounting.
const helper = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/install/portbee-mount",
);
const run = (...args: string[]) => {
  const result = spawnSync("bash", [helper, ...args], { encoding: "utf8" });
  return { code: result.status, text: `${result.stdout}${result.stderr}` };
};
const refused = (args: string[], why: RegExp) => {
  const result = run(...args);
  assert.equal(result.code, 2, `should be refused: ${args.join(" ")} → ${result.text}`);
  assert.match(result.text, why);
};

test(
  "the mount helper: only cifs/nfs shares, only in allowed folders, only safe options, never a credentials file from PortBee",
  { skip: process.platform !== "linux" && "Linux only" },
  () => {
    // Default place: /srv/portbee-shares only (unless /etc/portbee/mount-places lists others).
    const ok = "/srv/portbee-shares/x";
    refused(["-t", "cifs", "//fs/share"], /usage/);
    refused(["-t", "ext4", "/dev/sda1", ok, "-o", "rw"], /only cifs and nfs/);
    refused(["-t", "cifs", "/dev/sda1", ok, "-o", "rw"], /must look like \/\/server\/share/);
    refused(
      ["-t", "cifs", "//fs/share", "/etc/cron.d", "-o", "rw"],
      /folder must be inside one of/,
    );
    refused(
      ["-t", "cifs", "//fs/share", "/srv/portbee-shares/../../etc", "-o", "rw"],
      /folder must be inside one of/,
    );
    refused(
      ["-t", "cifs", "//fs/share", "/srv/portbee-shares", "-o", "rw"],
      /folder must be inside one of/,
    );
    refused(["-t", "cifs", "//fs/share", "/mnt/x", "-o", "rw"], /folder must be inside one of/);
    // Only options from the list (S-4a): spelled any way, a credentials option never gets through.
    for (const option of [
      "bind",
      "suid",
      "exec",
      "dev",
      "remount",
      "helper=/bin/sh",
      "x-systemd.automount",
      "credentials=/etc/shadow",
      "cred=/etc/shadow",
      "creds=/root/.smbcredentials",
      "credentialsx=/etc/shadow",
      "file_mode=4777",
      "uid=0x0",
    ]) {
      refused(["-t", "cifs", "//fs/share", ok, "-o", `rw,${option}`], /option not allowed/);
    }
    refused(["-t", "nfs", "nas:/vol", ok, "-o", "suid"], /option not allowed: suid/);
    // The account comes on standard input, only for Windows shares (S-4b).
    refused(
      ["-t", "nfs", "nas:/vol", ok, "-o", "rw", "--credentials-stdin"],
      /only for Windows \(cifs\) shares/,
    );
    // fstab: only a folder in an allowed place.
    refused(["--fstab", "/etc"], /folder must be inside one of/);
    refused(["--fstab"], /usage/);
  },
);
