import assert from "node:assert/strict";
import { test } from "vitest";
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";

// CPython 3.14.2 re._parser leaves an incomplete repetition token literal.
for (const pattern of ["{", "a{", "a{1", "a{x}", "a{}", "a{1,", "a{,2", "a{2,1", "a{4294967295", "a}"]) {
  test(`incomplete repetition is literal: ${pattern}`, () => {
    const search = compilePythonSearch(pattern, () => {}, 10_000, () => {});
    assert.equal(search(pattern), true);
    assert.equal(search("prefix" + pattern + "suffix"), true);
    assert.equal(search(pattern.slice(0, -1)), false);
    assert.equal(search("aaa"), false);
  });
}

test("literal braces preserve neighboring regex syntax", () => {
  for (const [pattern, texts, expected] of [
    ["^a{1}$", ["", "a", "aa"], [false, true, false]],
    ["^a{,2}$", ["", "a", "aa", "aaa"], [true, true, true, false]],
    ["^a{1,2}?$", ["", "a", "aa", "aaa"], [false, true, true, false]],
    ["^a\\{1\\}$", ["a{1}", "a", "a{1"], [true, false, false]],
    ["^{a}$", ["{a}", "a", "{a"], [true, false, false]],
    ["^a{1+$", ["a{1", "a{111", "a{"], [true, true, false]],
    ["^a+{x}$", ["a{x}", "aaa{x}", "{x}"], [true, true, false]],
    ["^(?:a{1}){2}$", ["a", "aa", "aaa"], [false, true, false]],
  ] as const) {
    const search = compilePythonSearch(pattern, () => {}, 10_000, () => {});
    assert.deepEqual(texts.map(search), expected, pattern);
  }
  for (const pattern of ["a{2,1}", "{1}", "^{1}", "a+{1}", "a{1}{2}", "a{4294967295}"]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 10_000, () => {}), CsvkitBlocked, pattern);
  }
});

test("literal fallback retains compilation, search, cancellation and memory budgets", () => {
  assert.throws(() => compilePythonSearch("a{" + "1".repeat(100), () => {}, 20, () => {}), /work budget/);
  const limited = compilePythonSearch("a{1", () => {}, 50, () => {});
  assert.throws(() => limited("a".repeat(100)), /work budget/);
  const reason = new Error("caller budget exhausted");
  for (const resource of ["work", "memory"] as const) {
    let exhausted = false;
    const check = () => { if (exhausted) throw reason; };
    const search = compilePythonSearch("a{1", resource === "work" ? check : () => {}, Infinity,
      resource === "memory" ? check : () => {});
    assert.equal(search("a{1"), true);
    exhausted = true;
    assert.throws(() => search("a{1"), error => error === reason);
  }
});
