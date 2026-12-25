import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

test("jq catches invalid implode elements and preserves Unicode (jq 1.8.2)", async () => {
  // Recorded jq 1.8.2 results; the engine tests cover the full type matrix.
  const result = await run(["-nc", '[65,"x",66], [65,nan,66], [65,128512] | try (implode | explode) catch .']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, [
    'string ("x") can\'t be imploded, unicode codepoint needs to be numeric',
    "number (null) can't be imploded, unicode codepoint needs to be numeric",
    [65, 128512],
  ].map(value => `${JSON.stringify(value)}\n`).join(""));
  assert.equal(result.stderr, "");
});
