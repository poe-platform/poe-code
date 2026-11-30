import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

for (const [source, text, expected] of [
  ["a(?=a)", "aa", "a"],
  ["a(?!b)", "aa", "a"],
  ["(?<=a)a", "aa", "a"],
  ["(?<!b)a", "aa", "a"],
  [String.raw`(a)\1`, "aa", "aa"],
  [String.raw`\u00e9`, "é", "é"],
]) test(`yq validation preserves the rust dialect: ${source}`, async () => {
  const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };
  const pattern = new Pattern(source!, true, false, "rust");
  assert.equal((await pattern.find(text!, budget))?.groups[0], expected);
  assert.throws(() => new Pattern(source!, true, false, "yq"), /error parsing regexp/u);
});
