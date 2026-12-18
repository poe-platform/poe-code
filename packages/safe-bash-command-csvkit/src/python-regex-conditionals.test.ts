import assert from "node:assert/strict";
import { test } from "vitest";
import reference from "../../../docs/csvkit/python-regex-reference.json" with { type: "json" };
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";

test("conditional search replays the frozen Python observation", () => {
  const item = reference.cases.find(item => item.category === "conditionals")!;
  assert.deepEqual(item.texts.map(compilePythonSearch(item.pattern, () => {}, 1000, () => {})), item.reference.matches);
});

for (const [pattern, texts, expected] of [
  ["^(a)?(?(1)b|c)$", ["ab", "c", "ac", "b", "ab", "c"], [true, true, false, false, true, true]],
  ["^(a?)(?(1)b|c)$", ["b", "ab", "c"], [true, true, false]],
  ["^(?P<letter>a)?(?(letter)b|c)$", ["ab", "c", "ac"], [true, true, false]],
  ["^(a)?(?(1)b)$", ["", "ab", "a", "b"], [true, true, false, false]],
  ["^(?:(a)c|a)(?(1)b|d)$", ["ad", "acb", "ab", "acd"], [true, true, false, false]],
  ["^(?:(a)|b)+(?(1)c|d)$", ["abc", "bd", "abd", "bc"], [true, true, false, false]],
  ["^(?=(a)?)(?(1)a|b)$", ["a", "b", "c"], [true, true, false]],
  ["^(?!(a))b(?(1)c|d)$", ["bd", "bc"], [true, false]],
  ["^(?(1)b|c)(a)$", ["ca", "ba"], [true, false]],
  ["^(a(?(1)b|c))$", ["ac", "ab"], [true, false]],
  ["^(a)?(?(1)(b|d)|c)(?(2)e|f)$", ["abe", "ade", "cf", "abf", "ce"], [true, true, true, false, false]],
  ["^(a)?(?(1)b|c)(?<=(?(1)b|c))$", ["ab", "c", "ac"], [true, true, false]],
] as const) test(`conditional participation ${pattern}`, () => {
  const search = compilePythonSearch(pattern, () => {}, 10_000, () => {});
  assert.deepEqual(texts.map(search), expected);
});

test("invalid conditional references, branches and lookbehinds stay explicit blockers", () => {
  for (const pattern of ["(?(0)a|b)", "(?(2)a|b)(c)", "(?(missing)a|b)", "(?(x)a|b)(?P<x>c)",
    "(a)(?(1)b|c|d)", "(a)(?(1)b", "(a)(?()b|c)", "(?<=(a)(?(1)b|c))", "(a)(?<=(?(1)b|cd))"]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 1000, () => {}), CsvkitBlocked, pattern);
  }
});

test("conditional compile and search preserve cumulative work, retention and cancellation", () => {
  const pattern = "^(a)?(?(1)b|c)$";
  assert.throws(() => compilePythonSearch(pattern, () => {}, 1, () => {}), /work budget/);
  assert.throws(() => compilePythonSearch("(a)(?(0000000001)b|c)", () => {}, 5, () => {}), /work budget/);
  const limited = compilePythonSearch(pattern, () => {}, 100, () => {});
  assert.equal(limited("ab"), true);
  assert.throws(() => { for (let i = 0; i < 10; i++) limited("c"); }, /work budget/);
  const reason = new Error("caller resource exhausted");
  assert.throws(() => compilePythonSearch(pattern, () => {}, Infinity, () => { throw reason; }), error => error === reason);
  for (const resource of ["work", "memory"] as const) {
    let exhausted = false;
    const check = () => { if (exhausted) throw reason; };
    const search = compilePythonSearch(pattern, resource === "work" ? check : () => {}, Infinity,
      resource === "memory" ? check : () => {});
    assert.equal(search("ac"), false);
    exhausted = true;
    assert.throws(() => search("ab"), error => error === reason);
  }
});

test("conditional capture states require retention admission during matching", () => {
  const reason = new Error("retained state budget");
  let retained = 0, limit = Infinity;
  const search = compilePythonSearch("^(a)?(?(1)b|c)$", () => {}, Infinity, bytes => {
    retained += bytes;
    if (retained > limit) throw reason;
  });
  // Admit the two-character subject and two capture slots, but no backtracking frame.
  limit = retained + 64 + 2 * 8 + 2 * 16;
  assert.throws(() => search("ab"), error => error === reason);
});
