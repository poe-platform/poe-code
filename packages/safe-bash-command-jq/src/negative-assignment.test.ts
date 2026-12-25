import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 caught values, including jq.test:213 and jq.test:217.
for (const [filter, input, stdout] of [
  ["try (.foo[-1] = 0) catch .", "null", '"Out of bounds negative array index"\n'],
  ["try (.foo[-2] = 0) catch .", "null", '"Out of bounds negative array index"\n'],
  ["try (.foo[-2] = 0) catch .", '{"foo":[1]}', '"Out of bounds negative array index"\n'],
  ["try (.foo[-1] = 0) catch .", '{"foo":[1]}', '{"foo":[0]}\n'],
  ["try (.foo[-2] = 0) catch .", '{"foo":[1,2]}', '{"foo":[0,2]}\n'],
  ["try (.foo[0] = 0) catch .", "null", '{"foo":[0]}\n'],
  ['try setpath(["foo",-1];0) catch .', "null", '"Out of bounds negative array index"\n'],
] as const) {
  test(`${filter} on ${input}`, async () => {
    const result = await run(["-c", filter], input);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  });
}
