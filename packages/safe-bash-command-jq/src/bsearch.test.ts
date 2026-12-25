import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 error, with an ordinary array-search control.
for (const [input, expected] of [
  ['"aa"', '["KO","string (\\"aa\\") cannot be searched from"]\n'],
  ['[0,1,2]', '["OK",0]\n'],
] as const) {
  test(`bsearch command: ${input}`, async () => {
    const result = await run(["-c", 'try ["OK", bsearch(0)] catch ["KO",.]'], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}
