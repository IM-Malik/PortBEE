import assert from "node:assert/strict";
import { test } from "node:test";

const { friendlyError } = await import("./errors.ts");

test("errors: the server's own messages pass through; raw ones become plain sentences", () => {
  assert.equal(
    friendlyError(new Error("10.0.0.1 is already in the list.")),
    "10.0.0.1 is already in the list.",
  );
  assert.match(friendlyError(new TypeError("Failed to fetch")), /Can't reach the PortBee server/);
  assert.match(
    friendlyError(
      new Error("Cannot read properties of undefined (reading 'x')"),
      "Could not save.",
    ),
    /^Could not save\. Reload the page/,
  );
  assert.match(
    friendlyError(new Error('[{"code":"too_small"}]'), "Could not add it."),
    /^Could not add it\./,
  );
  assert.equal(friendlyError(null, "Could not load."), "Could not load.");
});
