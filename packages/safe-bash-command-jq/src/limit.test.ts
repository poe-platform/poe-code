import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// jq 1.8.2 reports this count error before evaluating the stream.
for (const [filter, expected] of [
  ["try limit(-1; error) catch .", '"limit doesn\'t support negative count"\n'],
  ['try limit(-0.5; error("stream")) catch .', '"limit doesn\'t support negative count"\n'],
  ['[limit(0; error("stream"))]', "[]\n"],
  ['[limit(2; (1,2,error("stream")))]', "[1,2]\n"],
  ["[limit(1.5; range(4))]", "[0,1]\n"],
  ['try limit(error("count"); error("stream")) catch .', '"count"\n'],
] as const) {
  test(`limit count validation: ${filter}`, async () => {
    const result = await run(["-c", filter], "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}
