import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

test("jq catches invalid NaN suffixes and retains valid NaN (jq 1.8.2)", async () => {
  const result = await run(
    ["-c", 'try (fromjson | isnan) catch "invalid"'],
    '"NaN1"\n"NaN"',
  );
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '"invalid"\ntrue\n');
  assert.equal(result.stderr, "");
});
