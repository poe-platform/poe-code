import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

test("jq fromjson reports a single-quoted object key (jq 1.8.2)", async () => {
  // Recorded jq 1.8.2 error and a valid JSON control; no reference process.
  const result = await run(
    ["-c", "try fromjson catch ."],
    ["{'a': 123}", '{"a":123}'].map(value => JSON.stringify(value)).join("\n"),
  );
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, `${JSON.stringify("Invalid string literal; expected \", but got ' at line 1, column 5 (while parsing '{'a': 123}')")}\n{"a":123}\n`);
  assert.equal(result.stderr, "");
});
