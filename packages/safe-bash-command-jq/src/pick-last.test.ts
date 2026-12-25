import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

test("jq pick(last) preserves the negative path error and nested controls", async () => {
  // Recorded jq 1.8.2 error, with nested and successful path controls.
  const result = await run(
    ["-c", "[(try pick(.items | last) catch .), pick(.items | (first,last))]"],
    '{"items":[1,2]}',
  );
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '["Out of bounds negative array index",{"items":[2]}]\n');
  assert.equal(result.stderr, "");

  const array = await run(["-c", "try pick(last) catch ."], "[1,2]");
  assert.equal(array.exitCode, 0);
  assert.equal(array.stdout, '"Out of bounds negative array index"\n');
  assert.equal(array.stderr, "");
});
