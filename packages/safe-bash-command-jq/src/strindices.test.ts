import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 output; no reference process runs in tests.
for (const [input, argument, expected] of [
  ['"ababa"', '"ba"', "[1,3]\n"],
  ['"ééa"', '"é"', "[0,1]\n"],
  ["123", '"a"', '"number (123) cannot be searched, as it is not a string"\n'],
  ['"abc"', "123", '"number (123) is not a string"\n'],
] as const) {
  test(`_strindices command: ${input}, ${argument}`, async () => {
    const result = await run(["-c", `try _strindices(${argument}) catch .`], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  });
}

for (const [filter, arity] of [["_strindices", 0], ['_strindices("a"; "b")', 2]] as const) {
  test(`_strindices rejects arity ${arity} before reading input`, async () => {
    const input = { [Symbol.asyncIterator](): never { throw new Error("unexpected input read"); } };
    const result = await run([filter], input);
    assert.equal(result.exitCode, 3);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`_strindices/${arity} is not defined`), result.stderr);
  });
}

for (const limits of [{ maxSteps: 70 }, { maxCollectionSize: 2 }, { maxValueBytes: 16 }]) {
  test(`_strindices preserves ${Object.keys(limits)[0]}`, async () => {
    const result = await run(["-c", 'try _strindices("a") catch .'], JSON.stringify("a".repeat(12)), { limits });
    assert.equal(result.exitCode, 5);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`${Object.keys(limits)[0]} limit exceeded`), result.stderr);
  });
}
