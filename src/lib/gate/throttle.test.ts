import assert from "node:assert/strict";
import test from "node:test";
import { LoginThrottle, throttleKeys } from "./throttle.ts";

function make() {
  let time = 1_000_000;
  const throttle = new LoginThrottle({ limit: 3, windowMs: 60_000 }, () => time);
  return { throttle, advance: (ms: number) => (time += ms) };
}

test("allows tries until the limit, then reports the wait", () => {
  const { throttle } = make();
  const keys = throttleKeys("Alice", "10.0.0.5");
  for (let i = 0; i < 3; i++) {
    assert.equal(throttle.waitSeconds(keys), 0);
    throttle.fail(keys);
  }
  assert.equal(throttle.waitSeconds(keys), 60);
});

test("unlocks once the window has passed", () => {
  const { throttle, advance } = make();
  const keys = throttleKeys("alice", null);
  for (let i = 0; i < 3; i++) throttle.fail(keys);
  advance(61_000);
  assert.equal(throttle.waitSeconds(keys), 0);
});

test("success clears the count", () => {
  const { throttle } = make();
  const keys = throttleKeys("alice", "10.0.0.5");
  throttle.fail(keys);
  throttle.fail(keys);
  throttle.succeed(keys);
  throttle.fail(keys);
  assert.equal(throttle.waitSeconds(keys), 0);
});

test("one address guessing many usernames is still blocked", () => {
  const { throttle } = make();
  for (const name of ["a", "b", "c"]) throttle.fail(throttleKeys(name, "10.9.9.9"));
  assert.ok(throttle.waitSeconds(throttleKeys("someone-new", "10.9.9.9")) > 0);
});

test("username is case-insensitive and other users are unaffected", () => {
  const { throttle } = make();
  for (let i = 0; i < 3; i++) throttle.fail(throttleKeys("ALICE", null));
  assert.ok(throttle.waitSeconds(throttleKeys("alice", null)) > 0);
  assert.equal(throttle.waitSeconds(throttleKeys("bob", null)), 0);
});
