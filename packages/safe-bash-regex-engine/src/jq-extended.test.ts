import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };
// jq 1.7 documented extended-mode contract: ignore ASCII whitespace and # comments
// outside classes, preserving escapes and restoring the enclosing option scope.
for (const [source, input, expected, flags = ""] of [
  ["(?x:a b)", "ab", "ab"],
  ["(?x:a # ignored ) | [\n b)", "ab", "ab"],
  ["(?x:a \\# \\  b)", "a# b", "a# b"],
  ["(?x:[ #]+)", " # ", " # "],
  ["(?x:a b) c", "ab c", "ab c"],
  ["(?x:a b) c", "abc", undefined],
  ["(?x)a(?-x: b ) c", "a b c", "a b c"],
  ["(?x:a + ? )", "aaa", "a"],
  ["(?ix:a b)", "AB", "AB"],
  ["(?i:ab)", "AB", "AB"],
  ["a(?-x: b ) c", "a b c", "a b c", "x"],
  ["(?x:a\u00a0b)", "a\u00a0b", "a\u00a0b"],
] as const) test(`jq extended mode ${JSON.stringify(source)} on ${JSON.stringify(input)}`, async () => {
  assert.equal((await new Pattern(source, true, false, "jq", flags).find(input, budget))?.groups[0], expected);
});
