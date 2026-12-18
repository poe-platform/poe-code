import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

// Go regexp/syntax: Perl classes and word boundaries are ASCII; \s omits VT.
// https://pkg.go.dev/regexp/syntax#hdr-Syntax
for (const [source, text, expected] of [
  [String.raw`^\d+$`, "١", false],
  [String.raw`^\D+$`, "١", true],
  [String.raw`^[\d]+$`, "١", false],
  [String.raw`^\d+$`, "123", true],
  [String.raw`^\w+$`, "猫", false],
  [String.raw`^\W+$`, "猫", true],
  [String.raw`^[\w]+$`, "猫", false],
  [String.raw`^\w+$`, "a_9", true],
  [String.raw`^\w+$`, "ſK", false],
  [String.raw`(?i)^\w+$`, "ſK", true],
  [String.raw`(?i)^\W+$`, "ſK", false],
  [String.raw`(?i)^[\w]+$`, "ſK", true],
  [String.raw`(?i)\bK\b`, "K", false],
  [String.raw`^\s$`, "\u00a0", false],
  [String.raw`^\S$`, "\u00a0", true],
  [String.raw`^[\s]$`, "\u00a0", false],
  [String.raw`^\s$`, "\v", false],
  [String.raw`^\s+$`, " \t\n\r\f", true],
  [String.raw`\b猫\b`, "猫", false],
  [String.raw`\B猫\B`, "猫", true],
  [String.raw`\ba\b`, "猫a猫", true],
  [String.raw`\ba\b`, " a ", true],
  [String.raw`^\p{L}+$`, "猫", true],
  [String.raw`^\p{Nd}+$`, "١", true],
  ["(?i)^é$", "É", true],
] as const) {
  test(`yq Go classes: ${source} on ${JSON.stringify(text)}`, async () => {
    const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };
    assert.equal(Boolean(await new Pattern(source, true, false, "yq").find(text, budget)), expected);
  });
}

test("Rust keeps Unicode shorthand classes and word boundaries", async () => {
  const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };
  for (const [source, text] of [[String.raw`^\d+$`, "١"], [String.raw`^\w+$`, "猫"], [String.raw`^\s$`, "\u00a0"], [String.raw`\b猫\b`, "猫"]]) {
    assert.ok(await new Pattern(source!, true, false, "rust").find(text!, budget));
  }
});
