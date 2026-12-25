import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { JqParseError, jsonValues } from "./input.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { isNumber, numberValue } from "./numbers.js";

// Recorded jq 1.8.2 results; no reference process runs in tests.
for (const [input, filter, expected] of [
  ["NaN1", 'try (fromjson | isnan) catch "invalid"', '"invalid"'],
  ["sNaN1", 'try (fromjson | isnan) catch "invalid"', '"invalid"'],
  ["nan10", 'try (fromjson | isnan) catch "invalid"', '"invalid"'],
  ["NaN", "fromjson | isnan", "true"],
  ["-NaN", "fromjson | isnan", "true"],
  ["Infinity", "fromjson | isinfinite", "true"],
  ["-12.5", "fromjson", "-12.5"],
] as const) {
  test(`fromjson NaN suffix handling: ${input}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const output: string[] = [];
      for await (const value of session.run(input)) {
        output.push(await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 10000, limitName: "maxValueBytes" }));
      }
      assert.deepEqual(output, [expected]);
    } finally { await session.close(); }
  });
}

test("Python JSON profile keeps its separate nonfinite token grammar", async () => {
  for (const [token, expected] of [["NaN", NaN], ["Infinity", Infinity], ["-Infinity", -Infinity], ["12.5", 12.5]] as const) {
    const values = [];
    const input = { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(token); } };
    for await (const value of jsonValues(input, new Budget(resolveJqLimits(), new AbortController().signal), { profile: "python39" })) values.push(value);
    assert.equal(values.length, 1);
    assert.ok(isNumber(values[0]));
    assert.equal(numberValue(values[0]), expected);
  }
  for (const token of ["NaN1", "sNaN1", "nan10", "-NaN", "sNaN", "nan"]) {
    const input = { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(token); } };
    await assert.rejects(async () => {
      for await (const value of jsonValues(input, new Budget(resolveJqLimits(), new AbortController().signal), { profile: "python39" })) void value;
    }, JqParseError, token);
  }
});
