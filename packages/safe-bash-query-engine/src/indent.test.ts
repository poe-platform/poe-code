import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonFragments, renderJsonFragment, stringify } from "./input.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";

for (const [value, expected] of [
  [[1, { a: 2 }], '[\n1,\n{\n"a": 2\n}\n]'],
  [{ a: 2 }, '{\n"a": 2\n}'],
  [[], "[]"],
  [{}, "{}"],
  [42, "42"],
] satisfies [Json, string][]) {
  test(`zero-width pretty JSON renders and measures ${JSON.stringify(value)}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const format = { indent: "", pretty: true, ascii: false, color: false };
    const fragments = [...jsonFragments(value, budget, format)];
    assert.equal(fragments.map(fragment => renderJsonFragment(fragment, budget)).join(""), expected);
    const bytes = Buffer.byteLength(expected);
    assert.equal(fragments.reduce((total, fragment) => total + fragment.bytes, 0), bytes);
    assert.equal(await stringify(value, budget, format, bytes, "maxOutputBytes"), expected);
    await assert.rejects(stringify(value, budget, format, bytes - 1, "maxOutputBytes"), { message: "maxOutputBytes limit exceeded" });
    assert.equal(await stringify(value, budget, { indent: "", ascii: false, color: false }), JSON.stringify(value));
  });
}
