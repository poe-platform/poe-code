import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 results; no reference process runs in tests.
for (const [input, expected] of [
  ["[65,-1,66]", "[65,65533,66]\n"],
  ["[0,65,233,128512]", "[0,65,233,128512]\n"],
] as const) {
  test(`jq implode replaces negative scalars and preserves valid ones: ${input}`, async () => {
    const result = await run(["-c", "try (implode | explode) catch ."], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}
