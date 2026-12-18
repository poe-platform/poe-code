import assert from "node:assert/strict";
import test from "node:test";
import { limitsFor } from "safe-bash-network-engine/shared";
import { parseArguments } from "../../src/commands/network/args.js";

test("bundled curl removes sub-millisecond CLI deadlines while retaining the host cap", () => {
  const parsed = parseArguments([
    "--max-time", "0.0001", "--connect-timeout", "0.0001", "https://example.test",
  ], limitsFor({ maxTimeMs: 10 }));
  assert.equal(parsed.maxTimeMs, 10);
  assert.equal(parsed.connectTimeoutMs, undefined);
});
