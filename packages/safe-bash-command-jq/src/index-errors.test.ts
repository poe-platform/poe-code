import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 expectations; no reference process runs in tests.
for (const [input, filter, expected] of [
  ["[0,1,2,3]", '[.[] | try if . == 0 then error("foo") elif . == 1 then .a elif . == 2 then empty else . end catch .]', '["foo","Cannot index number with string (\\"a\\")",3]'],
  ["[]", "try 0[implode] catch .", '"Cannot index number with string (\\"\\")"'],
  ['"abc"', "try .[1.5] catch .", '"Cannot index string with number (1.5)"'],
  ["{}", "try .[1] catch .", '"Cannot index object with number (1)"'],
  ["{}", "try .[nan] catch .", '"Cannot index object with number"'],
  ["[]", "try .[true] catch .", '"Cannot index array with boolean"'],
  ["[10,20,30]", "[.[1.5], .[-1], .[9], .[nan]]", "[20,30,null,null]"],
  ['{"a":5}', "[.a, .missing]", "[5,null]"],
] as const) {
  test(`jq caught index errors: ${input} | ${filter}`, async () => {
    const result = await run(["-c", filter], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${expected}\n`);
    assert.equal(result.stderr, "");
  });
}
