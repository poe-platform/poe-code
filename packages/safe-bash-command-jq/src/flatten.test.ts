import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 caught error and valid-depth controls.
for (const [filter, expected] of [
  ["try flatten(-1) catch .", '"flatten depth must not be negative"\n'],
  ["flatten(0)", "[0,[1],[[2]],[[[3]]]]\n"],
  ["flatten(1)", "[0,1,[2],[[3]]]\n"],
  ["flatten", "[0,1,2,3]\n"],
] as const) {
  test(`flatten command: ${filter}`, async () => {
    const result = await run(["-c", filter], "[0, [1], [[2]], [[[3]]]]");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}
