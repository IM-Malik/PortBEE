import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isPrivateMac, lookupVendor, macHex, PRIVATE_ADDRESS } from "./vendor.ts";

const table = {
  "001122": "Broad Co",
  "0011223": "Narrow Co (MA-M)",
  "001122445": "Tiny Co (MA-S)",
};

describe("macHex", () => {
  it("understands every common format", () => {
    for (const mac of [
      "00:11:22:33:44:55",
      "00-11-22-33-44-55",
      "0011.2233.4455",
      "001122334455",
      " 00:11:22:33:44:55 ",
    ]) {
      assert.equal(macHex(mac), "001122334455");
    }
  });
  it("rejects things that are not a MAC", () => {
    for (const bad of [
      "",
      "00:11:22",
      "00:11:22:33:44:5g",
      "001122334455667788",
      "hello world",
      "0011.2233.4455 aa",
    ]) {
      assert.equal(macHex(bad), null, bad);
    }
  });
});

describe("lookupVendor", () => {
  it("uses the most specific registered prefix", () => {
    assert.equal(lookupVendor("00:11:22:44:50:00", table), "Tiny Co (MA-S)");
    assert.equal(lookupVendor("00:11:22:30:00:00", table), "Narrow Co (MA-M)");
    assert.equal(lookupVendor("00:11:22:99:00:00", table), "Broad Co");
  });
  it("returns null when unknown or not a MAC", () => {
    assert.equal(lookupVendor("3c:5a:b4:00:00:01", table), null);
    assert.equal(lookupVendor("nonsense", table), null);
  });
  it("labels randomized addresses instead of guessing a vendor", () => {
    assert.equal(isPrivateMac("02AABBCCDDEE"), true);
    assert.equal(isPrivateMac("001122334455"), false);
    assert.equal(lookupVendor("da:a1:19:00:00:01", table), PRIVATE_ADDRESS);
    assert.equal(lookupVendor("02:42:ac:11:00:02", table), PRIVATE_ADDRESS);
  });
});
