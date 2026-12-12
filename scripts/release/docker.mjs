#!/usr/bin/env node
/**
 * Builds the PortBee Docker image from a signed release file, so the image is an official build.
 * Run `npm run release` (or `npm run release -- --no-publish`) first.
 *
 *   npm run docker                        builds portbee:<version> and portbee:latest for
 *                                         linux/amd64, into this computer's Docker
 *   npm run docker -- --save              also writes releases/portbee-docker-<version>-amd64.tar
 *                                         (docker load -i … on the server)
 *   npm run docker -- --image ghcr.io/im-malik/portbee
 *                                         the name the image is built and tagged with (it is also
 *                                         what Settings → Updates shows in its commands)
 *   npm run docker -- --platform linux/arm64     another platform (ARM is for later: on an
 *                                         amd64 Linux computer it needs QEMU)
 *   npm run docker -- --version 1.2.0     another release in releases/
 *
 * Nothing is uploaded anywhere: publishing the image is a separate, deliberate step (docker push)
 * once it has been tested.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectRoot } from "./sign-build.mjs";

const args = process.argv.slice(2);
const option = (/** @type {string} */ name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};

const version =
  option("version") ??
  JSON.parse(readFileSync(path.join(projectRoot, "package.json"), "utf8")).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a version: ${version}`);
const image = option("image") ?? "portbee";
if (!/^[a-z0-9][a-z0-9._/:-]*$/.test(image) || /:[^/]*$/.test(image.split("/").at(-1) ?? ""))
  throw new Error(`Give the image name without a version, for example ghcr.io/im-malik/portbee.`);
// amd64 only for now; ARM (linux/arm64) is on the to-do list for later.
const platforms = option("platform") ?? "linux/amd64";
const nodeImage = option("node-image") ?? "node:22-bookworm-slim";

const release = path.join(projectRoot, "releases", `portbee-${version}.tar.gz`);
if (!existsSync(release))
  throw new Error(
    `No release file ${path.relative(projectRoot, release)}. Run npm run release -- --no-publish first.`,
  );

/**
 * Behind a company proxy (HTTPS_PROXY set here), the build's package downloads go through it too.
 * Docker's proxy build arguments are never stored in the image.
 */
function proxyArgs() {
  const names = ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"].filter(
    (name) => process.env[name] || process.env[name.toLowerCase()],
  );
  if (!names.length) return [];
  // A proxy on this computer (127.0.0.1) is only reachable from the build on the host network.
  return ["--network", "host", ...names.flatMap((name) => ["--build-arg", name])];
}

// A small build folder: only the release file and the Docker files go to Docker.
const context = mkdtempSync(path.join(os.tmpdir(), "portbee-docker-"));
try {
  for (const name of ["Dockerfile", "entrypoint.sh", "healthcheck.mjs"])
    cpSync(path.join(projectRoot, "docker", name), path.join(context, name));
  cpSync(release, path.join(context, path.basename(release)));

  const save = args.includes("--save");
  // One platform per build: Docker Engine's usual image store holds one platform per name, so a
  // two-platform image can't be loaded at once. This computer's own platform stays loaded in Docker
  // (to run it here); another one is only kept as a file (--save), for a server of that kind.
  const native = execFileSync("docker", ["version", "--format", "{{.Server.Arch}}"], {
    encoding: "utf8",
  }).trim();
  // Another platform first, this computer's last: each build is loaded into Docker (the only way
  // Docker Engine's own builder can output it) and saved to a file, and the last one loaded stays.
  const wanted = platforms
    .split(",")
    .map((item) => item.trim())
    .sort((a, b) => Number(a.endsWith(`/${native}`)) - Number(b.endsWith(`/${native}`)));
  const files = [];
  /** @type {string[]} */
  const failed = [];
  for (const platform of wanted) {
    const arch = platform.split("/")[1];
    const here = arch === native;
    const file = path.join(projectRoot, "releases", `portbee-docker-${version}-${arch}.tar`);
    if (!here && !save) {
      console.log(
        `Skipping ${platform}: this computer is ${native}, so that image can only be written to a file. Add --save for it.`,
      );
      continue;
    }
    console.log(
      `Building ${image}:${version} for ${platform}${here ? "" : " (for the file only)"}…`,
    );
    const build = [
      "buildx",
      "build",
      "--platform",
      platform,
      "--build-arg",
      `VERSION=${version}`,
      "--build-arg",
      `IMAGE=${image}`,
      "--build-arg",
      `NODE_IMAGE=${nodeImage}`,
      "--tag",
      `${image}:${version}`,
      "--tag",
      `${image}:latest`,
      ...proxyArgs(),
      "--load",
      context,
    ];
    try {
      execFileSync("docker", build, { stdio: "inherit" });
    } catch (err) {
      if (here) throw err;
      // Still build this computer's own platform; say what went wrong at the end.
      failed.push(
        `Building for ${platform} failed. If the log above says "exec format error", this ${native} computer can't run ${arch} build steps yet: on Linux, install QEMU once (sudo apt install qemu-user-static binfmt-support, or docker run --privileged --rm tonistiigi/binfmt --install ${arch}) and try again. Or build only this computer's platform: --platform linux/${native}.`,
      );
      continue;
    }
    if (save)
      execFileSync("docker", ["save", "--output", file, `${image}:${version}`, `${image}:latest`], {
        stdio: "inherit",
      });
    if (save) files.push(file);
  }
  for (const file of files)
    console.log(`  ${path.relative(projectRoot, file)}  (on the server: docker load -i <file>)`);
  if (failed.length) {
    process.exitCode = 1;
    for (const text of failed) console.error(`\n${text}`);
  }
  console.log(
    `${failed.length ? "Partly done" : "Done"}: ${image}:${version} and ${image}:latest${wanted.some((p) => p.endsWith(native)) ? ` (${native}, loaded into Docker here)` : ""}. Nothing was uploaded.`,
  );
} finally {
  rmSync(context, { recursive: true, force: true });
}
