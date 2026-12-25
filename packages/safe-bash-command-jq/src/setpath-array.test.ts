import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 expectations; no reference process runs in tests.
for (const [filter, stdout] of [
  ['try ["OK", setpath([[1]]; 1)] catch ["KO", .]', '["KO","Cannot update field at array index of array"]\n'],
  ['try ["OK", setpath([1]; 1)] catch ["KO", .]', '["OK",[null,1]]\n'],
  ['try ["OK", getpath([[1]])] catch ["KO", .]', '["KO","Cannot index array with array"]\n'],
] as const) {
  test(`jq array path component: ${filter}`, async () => {
    const result = await run(["-c", filter], "[]");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  });
}
