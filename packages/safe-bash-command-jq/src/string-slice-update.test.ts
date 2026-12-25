import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 caught value from jq.test:2479, with an array-write control.
for (const [filter, stdout] of [
  ['try ("foobar" | .[1.5:3.5] = "xyz") catch .', '"Cannot update string slices"\n'],
  ['[0,1,2,3,4] | .[1.5:3.5] = [9]', '[0,9,4]\n'],
] as const) {
  test(filter, async () => {
    const result = await run(["-c", filter], "null");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  });
}
