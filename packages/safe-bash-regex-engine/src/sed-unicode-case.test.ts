import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./text/budget.js";
import { BytePattern, Pattern, substitute, trySubstituteSync } from "./text/regex.js";

// Recorded GNU sed 4.9, LC_ALL=C.UTF-8: towupper/towlower map one character.
const cases = [
  ["Straße", "STRAßE", "straße"],
  ["İ", "İ", "i"],
  ["ﬃ", "ﬃ", "ﬃ"],
  ["École", "ÉCOLE", "école"],
  ["ASCIIabc", "ASCIIABC", "asciiabc"],
  ["ı", "I", "ı"],
  ["Σς", "ΣΣ", "σς"],
  ["ᾀᾇᾐᾗᾠᾧᾳῃῳ", "ᾈᾏᾘᾟᾨᾯᾼῌῼ", "ᾀᾇᾐᾗᾠᾧᾳῃῳ"],
  ["ᾈᾏᾘᾟᾨᾯᾼῌῼ", "ᾈᾏᾘᾟᾨᾯᾼῌῼ", "ᾀᾇᾐᾗᾠᾧᾳῃῳ"],
  ["𐐀𐐨", "𐐀𐐀", "𐐨𐐨"],
] as const;

for (const run of [substitute, trySubstituteSync]) {
  for (const bytes of [false, true]) {
    for (const [input, upper, lower] of cases) {
      for (const [escape, source, expected] of [["U", ".*", upper], ["u", ".", upper], ["L", ".*", lower], ["l", ".", lower]] as const) {
        test(`${run.name}: GNU single-character ${escape} on ${input}, bytes=${bytes}`, async () => {
          const env: Record<string, string> = { LC_ALL: "C.UTF-8" };
          const budget = new Budget({ env, signal: new AbortController().signal } as CommandContext, {});
          const pattern = bytes ? new BytePattern(source) : new Pattern(source, true, false, "sed");
          const text = bytes ? Buffer.from(input).toString("latin1") : input;
          const result = await run(text, pattern, `\\${escape}&`, budget, source === ".");
          assert.equal(bytes ? Buffer.from(result.text, "latin1").toString() : result.text, expected);
        });
      }
    }

    for (const [source, input, replacement, expected] of [
      ["(ß)(İ)(ﬃ)", "ßİﬃ", "\\U\\1\\L\\2\\U\\3", "ßiﬃ"],
      ["(ß)(İ)(ﬃ)", "ßİﬃ", "\\u\\1\\l\\2\\u\\3", "ßiﬃ"],
      ["a", "a", "\\Uß\\Lİ\\Uﬃ", "ßiﬃ"],
      ["a", "a", "\\uß\\lİ\\uﬃ", "ßiﬃ"],
      ["a", "a", "\\L\\ußİ\\Eİ", "ßiİ"],
    ] as const) {
      test(`${run.name}: Unicode captures and literals ${replacement}, bytes=${bytes}`, async () => {
        const env: Record<string, string> = { LC_ALL: "C.UTF-8" };
        const budget = new Budget({ env, signal: new AbortController().signal } as CommandContext, {});
        const pattern = bytes ? new BytePattern(Buffer.from(source).toString("latin1")) : new Pattern(source, true, false, "sed");
        const result = await run(bytes ? Buffer.from(input).toString("latin1") : input, pattern,
          bytes ? Buffer.from(replacement).toString("latin1") : replacement, budget, false);
        assert.equal(bytes ? Buffer.from(result.text, "latin1").toString() : result.text, expected);
      });
    }
  }
}
