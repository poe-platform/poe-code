import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Recorded jq 1.8.2 stdout for the two arithmetic-preview regressions.
for (const [input, filter, expected] of [
  ['"very-long-long-long-long-string"', 'try (.-.) catch .', '"string (\\"very-long-long-long-long...\\") and string (\\"very-long-long-long-long...\\") cannot be subtracted"\n'],
  ['123456789012345678901234567890', 'try (. + "x") catch .', '"number (12345678901234567890123456...) and string (\\"x\\") cannot be added"\n'],
  ['123456789012345678901234567890', 'try (. + "x") catch . == if have_decnum then "number (12345678901234567890123456...) and string (\\"x\\") cannot be added" else "number (12345678901234568000000000...) and string (\\"x\\") cannot be added" end', 'true\n'],
  ['7', 'try (.-.) catch .', '0\n'],
] as const) {
  test(`jq caught arithmetic preview for ${input}: ${filter}`, async () => {
    const result = await run(["-c", filter], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}
