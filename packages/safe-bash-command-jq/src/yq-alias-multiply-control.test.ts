import assert from "node:assert/strict";
import {test} from "node:test";
import {run} from "./test-helpers.js";

for (const [expression, expected] of [
  ["2 * 1.5", "3\n"],
  ['2 * "2"', "22\n"],
  ['"2" * 2', "22\n"],
  ['"n" * 1.5', "n\n"],
] as const) test(`jq multiplication retains JSON types: ${expression}`, async () => {
  const result = await run(["-nr", expression]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
});
