import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 expectations (jq.test:1575), with a string control.
for (const [input, stdout] of [
  ["123", '"trim input must be a string"\n"trim input must be a string"\n"trim input must be a string"\n'],
  ['"  hello  "', '"hello"\n"hello  "\n"  hello"\n'],
] as const) {
  test(`trim family on ${input}`, async () => {
    const result = await run(["-c", "try trim catch ., try ltrim catch ., try rtrim catch ."], input);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  });
}
