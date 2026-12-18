import assert from "node:assert/strict";
import { test } from "vitest";
import reference from "../../../docs/csvkit/python-regex-reference.json" with { type: "json" };
import { compilePythonSearch, CsvkitBlocked } from "./python-regex.js";

test("atomic search replays the frozen Python 3.14 observation", () => {
  const item = reference.cases.find(item => item.category === "atomic")!;
  assert.deepEqual(item.texts.map(compilePythonSearch(item.pattern, () => {}, 1000, () => {})), item.reference.matches);
  const control = compilePythonSearch("(?:a|ab)c", () => {}, 1000, () => {});
  assert.deepEqual(item.texts.map(control), [true, true]);
});

for (const [pattern, texts, expected] of [
  ["^(?>a*)a$", ["a", "aa"], [false, false]],
  ["^(?>a*?)a$", ["a", "aa"], [true, false]],
  ["^(?>a*ab)c$", ["abc", "aaabc", "ac"], [true, true, false]],
  ["^(?>a?)a$", ["a", "aa"], [false, true]],
  ["^(?>a{1,2})a$", ["aa", "aaa"], [false, true]],
  ["^(?>ab|a)b$", ["ab", "abb"], [false, true]],
  ["^(?>(?>a|ab)c|abc)$", ["abc", "ac", "abbc"], [true, true, false]],
  ["^(?:(?>a|ab)c|abc)$", ["abc", "ac"], [true, true]],
  ["^a*(?>ab)$", ["ab", "aaab"], [true, true]],
  ["^(?>a|ab)+c$", ["ac", "aac", "abc"], [true, true, false]],
  ["^(?>a?)*b$", ["b", "aab", "aaa"], [true, true, false]],
  ["^(?>)a$", ["a", ""], [true, false]],
  [String.raw`^(?>(a|ab))\1$`, ["aa", "abab"], [true, false]],
  [String.raw`^(?>(a+))\1$`, ["aa", "aaaa"], [false, false]],
  [String.raw`^(?>(a+?))\1$`, ["aa", "aaaa"], [true, false]],
  ["^(?>(?i:a+))A$", ["aA", "aaA"], [false, false]],
  ["(?<=(?>a|b))c", ["ac", "bc", "dc"], [true, true, false]],
  ["(?<=(?>a{2}))b", ["aab", "ab"], [true, false]],
  ["^(?=(?>a*)a)a$", ["a", "aa"], [false, false]],
] as const) test(`atomic commitment ${pattern}`, () => {
  const search = compilePythonSearch(pattern, () => {}, 10_000, () => {});
  assert.deepEqual(texts.map(search), expected);
});

test("atomic syntax and variable-width lookbehind errors remain explicit blockers", () => {
  for (const pattern of ["(?>a", "(? >a)", "(?<=(?>a|ab))c", "(?<=(?>a*))b"]) {
    assert.throws(() => compilePythonSearch(pattern, () => {}, 1000, () => {}), CsvkitBlocked);
  }
});

test("atomic groups preserve compile work and cumulative search budgets", () => {
  const pattern = "(?>a|ab)c";
  assert.throws(() => compilePythonSearch(pattern, () => {}, 1, () => {}), /work budget/);
  assert.throws(() => compilePythonSearch("(?>abcdefgh)", () => {}, 5, () => {}), /work budget/);
  const search = compilePythonSearch(pattern, () => {}, 100, () => {});
  assert.equal(search("ac"), true);
  assert.throws(() => { for (let i = 0; i < 10; i++) search("ac"); }, /work budget/);
});

test("atomic compile and search preserve caller work, retention and cancellation errors", () => {
  const reason = new Error("caller resource exhausted");
  assert.throws(() => compilePythonSearch("(?>a*)", () => {}, Infinity, () => { throw reason; }), error => error === reason);
  for (const resource of ["work", "memory"] as const) {
    let remaining = Infinity;
    const check = () => { if (--remaining < 0) throw reason; };
    const search = compilePythonSearch("^(?>a*)a$", resource === "work" ? check : () => {}, Infinity,
      resource === "memory" ? check : () => {});
    assert.equal(search("a"), false);
    remaining = resource === "work" ? 12 : 2;
    assert.throws(() => search("aaaa"), error => error === reason);
  }
});
