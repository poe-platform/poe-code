import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded with jq 1.8.2; no reference process runs in tests.
for (const [filter, stdout] of [
  ["try ([range(3)] | .[nan] = 9) catch .", '"Cannot set array element at NaN index"\n'],
  ["[range(3)] | .[1] = 9", "[0,9,2]\n"],
] as const) {
  test(`NaN array assignment: ${filter}`, async () => {
    const result = await run(["-c", filter], "null");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  });
}
