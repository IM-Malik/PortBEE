import assert from "node:assert/strict";
import test from "node:test";
import { parseQuery, stringifyQuery } from "./query.ts";
import {
  DEFAULT_TOOL,
  paramsOf,
  parseSearch,
  placeOf,
  searchFor,
  SETTINGS_IDS,
  TOOL_IDS,
  validateSearch,
} from "./search.ts";

test("every tool and settings section round-trips through the address", () => {
  for (const tool of TOOL_IDS) {
    for (const settings of [undefined, ...SETTINGS_IDS]) {
      const back = parseSearch(parseQuery(stringifyQuery(searchFor(tool, settings))));
      assert.equal(back.tool ?? DEFAULT_TOOL, tool);
      assert.equal(back.settings, settings);
    }
  }
});

test("the first tool is the bare address, and empty settings leave no trace", () => {
  assert.deepEqual(searchFor("hosts"), {});
  assert.deepEqual(searchFor("hosts", null), {});
  assert.deepEqual(searchFor("ipam"), { tool: "ipam" });
  assert.deepEqual(searchFor("ipam", "audit"), { tool: "ipam", settings: "audit" });
  assert.deepEqual(searchFor("hosts", "users"), { settings: "users" });
});

test("what is open inside a tool is kept, only for the tool that owns it", () => {
  assert.deepEqual(
    searchFor("ipam", null, { net: "10.1.4.0/22", ip: "10.1.4.9", tab: "jobs", schedules: "open" }),
    {
      tool: "ipam",
      net: "10.1.4.0/22",
      ip: "10.1.4.9",
      schedules: "open",
    },
  );
  assert.deepEqual(
    searchFor("backups", null, {
      tab: "browse",
      device: "10.0.0.1",
      version: "v1",
      net: "10.0.0.0/8",
    }),
    {
      tool: "backups",
      tab: "browse",
      device: "10.0.0.1",
      version: "v1",
    },
  );
  assert.deepEqual(
    searchFor("portsec", null, { view: "diagram", scope: "secured", states: "err,violations" }),
    { tool: "portsec", view: "diagram", scope: "secured", states: "err,violations" },
  );
  assert.deepEqual(searchFor("renewals", null, { tab: "alerts", ending: "week" }), {
    tool: "renewals",
    tab: "alerts",
    ending: "week",
  });
  assert.deepEqual(searchFor("ping", null, { mode: "trace" }), { tool: "ping", mode: "trace" });
  // Host Check has nothing inside it to keep.
  assert.deepEqual(searchFor("hosts", null, { tab: "jobs" }), {});
  // With Settings open, the tool's own parameters are not kept; the section's are.
  assert.deepEqual(searchFor("ipam", "roles", { net: "10.1.4.0/22", role: "helpdesk" }), {
    tool: "ipam",
    settings: "roles",
    role: "helpdesk",
  });
  assert.deepEqual(searchFor("hosts", "https", { way: "files" }), {
    settings: "https",
    way: "files",
  });
});

test("values outside a parameter's list, or odd text, are dropped", () => {
  assert.deepEqual(parseSearch({}), {});
  assert.deepEqual(parseSearch({ tool: "nope", settings: "nope" }), {});
  assert.deepEqual(parseSearch({ tool: ["ipam"], settings: 3 }), {});
  assert.deepEqual(parseSearch({ tool: "ipam", extra: "x" }), { tool: "ipam" });
  assert.deepEqual(parseSearch({ tool: "__proto__", settings: "constructor" }), {});
  assert.deepEqual(parseSearch({ settings: "audit" }), { settings: "audit" });
  assert.deepEqual(parseSearch({ tool: "backups", tab: "nope" }), { tool: "backups" });
  assert.deepEqual(parseSearch({ tool: "portsec", view: "diagram", tab: "jobs" }), {
    tool: "portsec",
    view: "diagram",
  });
  assert.deepEqual(parseSearch({ tool: "backups", device: "x".repeat(201) }), { tool: "backups" });
  assert.deepEqual(parseSearch({ tool: "backups", device: "a\nb" }), { tool: "backups" });
  assert.deepEqual(parseSearch({ tool: "backups", device: "   " }), { tool: "backups" });
  assert.deepEqual(parseSearch({ tool: "backups", device: 10 }), { tool: "backups", device: "10" });
});

test("a place's parameters are read back from an address", () => {
  const search = parseSearch(
    parseQuery("?tool=ipam&net=10.1.4.0/22&ip=10.1.4.9&settings=zzz&junk=1"),
  );
  assert.deepEqual(paramsOf(search), { net: "10.1.4.0/22", ip: "10.1.4.9" });
  assert.equal(placeOf("ipam"), "ipam");
  assert.equal(placeOf("ipam", "roles"), "settings:roles");
});

test("the route's search names every key, so a bad value can't survive the router's merge", () => {
  const dropped = validateSearch({
    tool: "nope",
    settings: "zzz",
    net: "10.0.0.0/8",
    tab: "jobs",
    x: "1",
  });
  for (const key of ["tool", "settings", "net", "tab", "device", "view", "role", "way"]) {
    assert.ok(key in dropped, key);
    assert.equal(dropped[key], undefined, key);
  }
  const merged = { ...{ tool: "nope", settings: "zzz", net: "10.0.0.0/8" }, ...dropped };
  assert.equal(merged.tool, undefined, "overrides the raw value");
  assert.equal(merged.net, undefined, "a parameter of a tool that isn't open is dropped");
  const kept = validateSearch({ tool: "ipam", net: "10.1.4.0/22" });
  assert.equal(kept.tool, "ipam");
  assert.equal(kept.net, "10.1.4.0/22");
});

test("the address keeps values readable and as plain text", () => {
  assert.equal(stringifyQuery({}), "");
  assert.equal(stringifyQuery({ tool: undefined }), "");
  assert.equal(stringifyQuery({ tool: "ipam", net: "10.1.4.0/22" }), "?tool=ipam&net=10.1.4.0/22");
  assert.equal(
    stringifyQuery({ tool: "portsec", states: "err,violations" }),
    "?tool=portsec&states=err,violations",
  );
  assert.equal(stringifyQuery({ version: "2026-11-24T02:00:00" }), "?version=2026-11-24T02:00:00");
  assert.equal(stringifyQuery({ device: "123" }), "?device=123", "digits are not quoted");
  assert.equal(stringifyQuery({ role: "help desk & more" }), "?role=help+desk+%26+more");
  assert.deepEqual(parseQuery("?tool=ipam&net=10.1.4.0/22&device=123&role=help+desk+%26+more"), {
    tool: "ipam",
    net: "10.1.4.0/22",
    device: "123",
    role: "help desk & more",
  });
  assert.deepEqual(parseQuery("tool=a&tool=b"), { tool: "a" }, "the first of a repeated name wins");
  assert.deepEqual(parseQuery("?__proto__=x&a=1"), { a: "1" });
  assert.deepEqual(parseQuery(""), {});
});

test("the address kept for single sign-on only ever returns to a local page", async () => {
  const { safeReturn } = await import("./return.ts");
  assert.equal(safeReturn("/?tool=ipam&net=10.1.4.0/22"), "/?tool=ipam&net=10.1.4.0/22");
  assert.equal(safeReturn("/"), "/");
  for (const bad of [
    undefined,
    null,
    3,
    "",
    "ipam",
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example",
    "/ with space",
    "/\nx",
    "/sso/callback?code=1",
    "/sso",
    "x".repeat(700),
  ]) {
    assert.equal(safeReturn(bad), "/", String(bad));
  }
});
