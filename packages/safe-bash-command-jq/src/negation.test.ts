import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 output; no reference process runs in tests.
for (const [input, filter, expected] of [
  ['"foo"', "try -.? catch .", '"string (\\"foo\\") cannot be negated"\n'],
  ['"very-long-long-long-long-string"', "try -. catch .", '"string (\\"very-long-long-long-long...\\") cannot be negated"\n'],
  ['"xxxx☆☆☆☆☆☆☆☆"', "try -. catch .", '"string (\\"xxxx☆☆☆☆☆☆...\\") cannot be negated"\n'],
  ["2", "try -. catch .", "-2\n"],
] as const) {
  test(`unary negation command: ${input}`, async () => {
    const result = await run(["-c", filter], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}
