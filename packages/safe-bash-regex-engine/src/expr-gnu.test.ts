import assert from "node:assert/strict";
import test from "node:test";
import { matchExprSteps } from "./bre-engine.js";
import { exprMatchCeilings, type ExprMatchDescriptor } from "./execution/protocol.js";

// Recorded GNU coreutils expr 9.4 results in C.UTF-8. No native process in tests.
const cases = [
  ["abc_9!", "\\w*", "5"], ["! a", "\\W*", "2"],
  [" \ta", "\\s*", "2"], ["abc ", "\\S*", "3"],
  ["abc!", "\\babc\\b", "3"], ["abcd", "abc\\b", "0"],
  ["ab", "a\\Bb", "2"], ["ab", "\\Bab", "0"],
  ["ab", "\\<ab\\>", "2"], ["abc", "ab\\>", "0"],
  ["ab", "\\`ab\\'", "2"], ["abx", "\\`ab\\'", "0"],
  ["a\n", "a\\'", "0"], ["é_!", "\\w*", "2"],
  ["é!", "\\bé\\b", "1"], ["!", "\\b!", "0"],
  ["!", "\\B!", "1"], ["q", "\\q", "1"], ["0", "\\0", "1"],
  ["aa", "\\(a*\\)*\\1", "a"], ["aaa", "\\(a*\\)*\\1", ""],
  ["", "\\(a*\\)*\\1", ""], ["a", "\\(a*\\)*\\1", ""],
  ["aaa", "a\\{,2\\}", "2"], ["aaa", "a\\{,\\}", "3"],
  ["aa", "a**", "2"], ["aaa", "a\\+\\?", "3"],
  ["aaa", "a\\{2\\}*", "2"], ["?", "\\?", "1"],
  ["+", "\\+", "1"], ["{2}", "\\{2\\}", "3"],
  ["*a", "^*a", "2"], ["a", "\\b*a", "0"],
  ["*a", "\\b*a", "0"], ["a*", "a\\b*", "2"],
  ["aa", "\\(a\\)\\1", "a"], ["aaa", "a\\{1,2\\}", "2"],
] as const;

function match(pattern: string, subject: string, limits = exprMatchCeilings, profile: ExprMatchDescriptor["profile"] = "utf8-scalar") {
  const execution = matchExprSteps({ kind: "expr-match", pattern: new TextEncoder().encode(pattern), profile, limits }, new TextEncoder().encode(subject));
  let step = execution.next();
  while (!step.done) step = execution.next();
  return step.value;
}

for (const [subject, pattern, expected] of cases) test(`expr GNU BRE ${JSON.stringify(pattern)} on ${JSON.stringify(subject)}`, () => {
  const result = match(pattern, subject);
  const span = result.hasCapture ? result.capture : result.overall;
  const selected = span ? new TextDecoder().decode(new TextEncoder().encode(subject).subarray(span.start, span.end)) : "";
  assert.equal(result.hasCapture ? selected : String(Array.from(selected).length), expected);
});

test("expr GNU extensions retain byte profiles and exact work limits", () => {
  assert.deepEqual(match("\\w*", "é", exprMatchCeilings, "byte").overall, { start: 0, end: 0 });
  for (const [subject, pattern] of [["é!", "\\bé\\b"], ["aa", "\\(a*\\)*\\1"]]) {
    const result = match(pattern!, subject!);
    assert.equal(match(pattern!, subject!, { ...exprMatchCeilings, maxSteps: result.steps }).matched, true);
    assert.throws(() => match(pattern!, subject!, { ...exprMatchCeilings, maxSteps: result.steps - 1 }), { category: "limit" });
    assert.throws(() => match(pattern!, subject!, { ...exprMatchCeilings, maxAllocatedUnits: 1 }), { category: "limit" });
  }
  assert.throws(() => match("\\(a*\\)*\\1", "aa", { ...exprMatchCeilings, maxStates: 1 }), { category: "limit" });
  for (const pattern of ["\\1", "a\\{2,1\\}", "a\\{32768\\}"]) assert.throws(() => match(pattern, "a"), { category: "syntax" });
});
