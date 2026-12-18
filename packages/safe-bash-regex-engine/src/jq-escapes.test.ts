import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };

// Oniguruma RE: named backreferences and hexadecimal character escapes.
for (const [source, input, expected] of [
  [String.raw`(?<x>a)\k<x>`, "aa", "aa"],
  [String.raw`(?<x>a)\k'x'`, "aa", "aa"],
  [String.raw`(?<x>a)\k<x>`, "ab", undefined],
  [String.raw`(?i:(?<x>a)\k<x>)`, "aA", "aA"],
  [String.raw`\x41`, "A", "A"],
  [String.raw`[\x41-\x43]+`, "ABC", "ABC"],
  [String.raw`\x{1F600}`, "😀", "😀"],
  [String.raw`(a)\1`, "aa", "aa"],
  [String.raw`\n`, "\n", "\n"],
] as const) test(`jq escape ${source} on ${JSON.stringify(input)}`, async () => {
  assert.equal((await new Pattern(source, true, false, "jq").find(input, budget))?.groups[0], expected);
});

for (const source of [String.raw`\k<missing>`, String.raw`(?<x>\k<x>)`, String.raw`(?<x>a)\k<x`, String.raw`\x{}`, String.raw`\x{110000}`, String.raw`\x{41`, String.raw`\xGG`]) {
  test(`jq rejects malformed escape ${source}`, () => {
    assert.throws(() => new Pattern(source, true, false, "jq"));
  });
}
