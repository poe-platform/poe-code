import assert from "node:assert/strict";
import { test } from "node:test";
import { matchPattern } from "./pattern.js";

test("shell patterns match complete strings with wildcards, escapes, ranges and character classes", () => {
  for (const [value, pattern, expected] of [
    ["", "*", true], ["", "?", false], ["abc", "a*c", true], ["abc", "a*d", false],
    ["abbbc", "a*b?c", true], ["a\nb", "a?b", true], ["💡", "?", true],
    ["*", "\\*", true], ["a", "\\*", false], ["\\a", "\\\\a", true],
    ["b", "[a-c]", true], ["z", "[a-c]", false], ["z", "[!a-c]", true],
    ["c", "[^a-c]", false], ["]", "[]a]", true], ["-", "[a\\-z]", true],
    ["c", "[a\\-z]", false], ["[abc", "[abc", true], ["[]", "[]", true],
    ["8", "[[:digit:]]", true], ["é", "[[:digit:]]", false], ["A", "[[:alpha:]]", true],
    ["_", "[[:word:]]", true], ["\t", "[[:space:]]", true], ["G", "[[:xdigit:]]", false],
    ["é", "[à-ê]", true], ["/", "*", true], ["abc", "b", false],
  ] as const) {
    let work = 0;
    assert.equal(matchPattern(value, pattern, amount => { work += amount; }, true), expected, `${JSON.stringify(value)} / ${pattern}`);
    assert.ok(work >= value.length + pattern.length);
  }
});

test("pattern work bounds compilation and backtracking before unbounded matching", () => {
  for (const [value, pattern] of [["a".repeat(100), "*" + "a".repeat(20) + "b"], ["x", "[" + "a".repeat(100) + "]"]]) {
    let work = 0;
    assert.throws(() => matchPattern(value!, pattern!, amount => {
      work += amount;
      if (work > 150) throw new Error("work limit");
    }), /work limit/);
  }
});

test("unsupported character classes fail explicitly", () => {
  for (const pattern of ["[[:unknown:]]", "[[:constructor:]]"]) {
    assert.throws(() => matchPattern("a", pattern, () => {}), /unsupported/i);
  }
});

test('equivalence suffix continuations use explicit frames and bound deferred parsing', () => {
  let spent = 0;
  assert.equal(matchPattern('a'.repeat(80), '[[=a=]]'.repeat(80), amount => {
    spent += amount; if (spent > 200000) throw new Error('work limit');
  }), true);
  assert.ok(spent > 80);
  spent = 0;
  assert.throws(() => matchPattern('a'.repeat(2000), '[[=a=]]'.repeat(2000), amount => {
    spent += amount; if (spent > 40000) throw new Error('work limit');
  }), /work limit/);
});
