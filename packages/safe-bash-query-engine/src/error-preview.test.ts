import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq 1.8.2 caught values, including jq.test:2001 and jq.test:2014.
for (const [filter, expected] of [
  ['"very-long-long-long-long-string" | try (.-.) catch .', 'string ("very-long-long-long-long...") and string ("very-long-long-long-long...") cannot be subtracted'],
  ['123456789012345678901234567890 | try (. + "x") catch .', 'number (12345678901234567890123456...) and string ("x") cannot be added'],
  ['123456789012345678901234567890 | try (. + "x") catch . == if have_decnum then "number (12345678901234567890123456...) and string (\\"x\\") cannot be added" else "number (12345678901234568000000000...) and string (\\"x\\") cannot be added" end', true],
  ['"short" | try (.-.) catch .', 'string ("short") and string ("short") cannot be subtracted'],
  ['7 | try (.-.) catch .', 0],
] as const) {
  test(`caught arithmetic value: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const output = [];
      for await (const value of session.run(null)) output.push(value);
      assert.deepEqual(output, [expected]);
    } finally { await session.close(); }
  });
}
