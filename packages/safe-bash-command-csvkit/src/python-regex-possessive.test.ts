import assert from "node:assert/strict";
import { test } from "vitest";
import reference from "../../../docs/csvkit/python-regex-reference.json" with { type: "json" };
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";

test("possessive search replays the frozen Python 3.14 observation", () => {
  const item = reference.cases.find(item => item.category === "possessive")!;
  assert.deepEqual(item.texts.map(compilePythonSearch(item.pattern, () => {}, 1000, () => {})), item.reference.matches);
});

for (const [pattern, texts, expected] of [
  ["^a*+a$", ["a", "aa", "aaa"], [false, false, false]],
  ["^a++a$", ["a", "aa", "aaa"], [false, false, false]],
  ["^a?+a$", ["a", "aa", "aaa"], [false, true, false]],
  ["^a{1,2}+a$", ["aa", "aaa", "aaaa"], [false, true, false]],
  ["^a{2}+a$", ["aa", "aaa", "aaaa"], [false, true, false]],
  ["^a{,2}+a$", ["a", "aa", "aaa"], [false, false, true]],
  ["^a{2,}+a$", ["aa", "aaa", "aaaa"], [false, false, false]],
  ["^a{0}+a$", ["", "a", "aa"], [false, true, false]],
  ["^a{1,2}a$", ["aa", "aaa", "aaaa"], [true, true, false]],
  ["^a{1,2}?a$", ["aa", "aaa", "aaaa"], [true, true, false]],
  ["^(?>a{1,2})a$", ["aa", "aaa", "aaaa"], [false, true, false]],
  ["^(?:ab|a)++b$", ["ab", "abb", "aab"], [false, true, false]],
  ["^(?:ab|a)+b$", ["ab", "abb", "aab"], [true, true, true]],
  ["^(?:a?)*+b$", ["b", "aab", "aaa"], [true, true, false]],
  ["^(?:a?){2,3}+b$", ["b", "aab", "aaaab"], [true, true, false]],
  [String.raw`^(a)++\1$`, ["aa", "aaa"], [false, false]],
  [String.raw`^(a|b)++-\1$`, ["ab-b", "ab-a"], [true, false]],
  ["^(?:a++b|a+)a$", ["aa", "aaa", "aba"], [true, true, true]],
  ["(?<=a{2}+)b", ["aab", "ab"], [true, false]],
  ["^(?=a*+a)a$", ["a", "aa"], [false, false]],
  ["(?i)^a++A$", ["aA", "aaA"], [false, false]],
  ["^😀?+😀$", ["😀", "😀😀"], [false, true]],
] as const) test(`possessive commitment ${pattern}`, () => {
  const search = compilePythonSearch(pattern, () => {}, 10_000, () => {});
  assert.deepEqual(texts.map(search), expected);
});

test("possessive suffixes reject multiple repeats and variable-width lookbehind", () => {
  for (const pattern of ["a*?+", "a++?", "a+++", "a?+*", "a{1,2}++", "a{2,1}+", "(?<=a++)b"]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 1000, () => {}), CsvkitBlocked, pattern);
  }
});

test("possessive repeats preserve compile work and cumulative evaluation budgets", () => {
  assert.throws(() => compilePythonSearch("a{123}+", () => {}, 1, () => {}), /work budget/);
  const search = compilePythonSearch("^a++b$", () => {}, 100, () => {});
  assert.equal(search("ab"), true);
  assert.throws(() => { for (let i = 0; i < 10; i++) search("ab"); }, /work budget/);
});

test("possessive repeats preserve caller work, memory and cancellation errors", () => {
  const reason = new Error("caller resource exhausted");
  for (const resource of ["work", "memory"] as const) {
    let remaining = 0;
    const check = () => { if (--remaining < 0) throw reason; };
    const step = resource === "work" ? check : () => {};
    const retain = resource === "memory" ? check : () => {};
    assert.throws(() => compilePythonSearch("^a*+a$", step, Infinity, retain), error => error === reason);
    remaining = Infinity;
    const search = compilePythonSearch("^a*+a$", step, Infinity, retain);
    assert.equal(search("a"), false);
    remaining = resource === "work" ? 12 : 2;
    assert.throws(() => search("aaaa"), error => error === reason);
  }
});
