import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncTimeout } from "./index.js";

test("synchronous timeout preserves signed decimal integers without rounding", () => {
  for (const value of ["9007199254740993", "-9007199254740993", "9223372036854775807", "-9223372036854775808", "42", "0"]) {
    assert.equal(evalSyncTimeout(["1", "printf", "%d", value]), value);
  }
});

test("synchronous timeout defers printf values needing full numeric parsing or diagnostics", () => {
  for (const value of ["010", "08", "9223372036854775808", "-9223372036854775809"]) {
    assert.equal(evalSyncTimeout(["1", "printf", "%d", value]), undefined);
  }
});

test("synchronous timeout uses external true information semantics", () => {
  assert.ok(evalSyncTimeout(["1", "true", "--help"])?.startsWith("Usage: true "));
  assert.equal(evalSyncTimeout(["1", "true", "--version"]), "true (safe-bash virtual implementation)\n");
  assert.equal(evalSyncTimeout(["1", "true"]), "");
  assert.equal(evalSyncTimeout(["1", "true", "--help", "ignored"]), "");
  assert.equal(evalSyncTimeout(["1", "echo", "hello"]), "hello\n");
  assert.equal(evalSyncTimeout(["1", "false"]), undefined);
});
