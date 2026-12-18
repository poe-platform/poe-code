import assert from "node:assert/strict";
import test from "node:test";
import { limitsFor } from "safe-bash-network-engine/shared";
import { parseArguments } from "./args.js";

for (const [seconds, milliseconds] of [["0.0001", 0], ["0.0019", 1], ["0.002", 2]] as const) {
  test(`timeouts truncate ${seconds} seconds to ${milliseconds} milliseconds`, () => {
    const limits = limitsFor({ maxTimeMs: 10 });
    const total = parseArguments(["--max-time", seconds, "https://example.test"], limits);
    assert.equal(total.maxTimeMs, milliseconds === 0 ? 10 : milliseconds);
    const connection = parseArguments(["--connect-timeout", "0.005", "--connect-timeout", seconds, "https://example.test"], limits);
    assert.equal(connection.connectTimeoutMs, milliseconds === 0 ? undefined : milliseconds);
    assert.equal(connection.maxTimeMs, 10);
  });
}

test("timeout truncation preserves host caps and an explicit transfer timeout", () => {
  const limits = limitsFor({ maxTimeMs: 10 });
  const capped = parseArguments(["--max-time", "0.0109", "--connect-timeout", "0.0209", "https://example.test"], limits);
  assert.equal(capped.maxTimeMs, 10);
  assert.equal(capped.connectTimeoutMs, 10);
  const transfer = parseArguments(["--max-time", "0.002", "--connect-timeout", "0.0001", "https://example.test"], limits);
  assert.equal(transfer.maxTimeMs, 2);
  assert.equal(transfer.connectTimeoutMs, undefined);
});
