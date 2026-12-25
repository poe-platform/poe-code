import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 errors through the command and its published query engine.
for (const [filter, input, expected] of [
  ['try path(.a | map(select(.b == 0)) | .[0]) catch .', '{"a":[{"b":0}]}', 'Invalid path expression near attempt to access element 0 of [{"b":0}]'],
  ['try ((map(select(.a == 1))[].a) |= .+1) catch .', '[{"a":0},{"a":1}]', 'Invalid path expression near attempt to iterate through [{"a":1}]'],
] as const) {
  test(`jq catches computed path errors: ${filter}`, async () => {
    const result = await run(["-c", filter], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${JSON.stringify(expected)}\n`);
  });
}
