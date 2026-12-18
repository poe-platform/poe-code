import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled dd falls back when record conversion exceeds synchronous capacity", () => {
  const encoder = new TextEncoder();
  assert.equal(evalSyncDd(encoder.encode("\n".repeat(5)),
    ["conv=block", "cbs=4096", "status=none"]), undefined);
  assert.equal(evalSyncDd(encoder.encode("\n".repeat(4)),
    ["conv=block", "cbs=4096", "status=none"]), " ".repeat(16384));
  assert.equal(evalSyncDd(encoder.encode("x".repeat(8193)),
    ["conv=unblock", "cbs=1", "status=none", "of=/dev/null"]), undefined);
});
