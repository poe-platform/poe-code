import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";

const budget = { step() {}, async checkpoint() {}, maxBufferBytes: 65536 };

// Oniguruma's Unicode POSIX classes, including distinctions from glibc C.UTF-8.
for (const [name, members, nonmembers] of [
  ["alpha", ["a", "é", "Ω", "中", "𠀀", "\u0345"], ["１", "1", "!"]],
  ["alnum", ["a", "é", "１", "٣"], ["²", "_", "!"]],
  ["digit", ["1", "１", "٣", "𝟙"], ["a", "²", "Ⅷ"]],
  ["lower", ["a", "é", "ω"], ["A", "Ω", "１", "ǅ", "ᾈ"]],
  ["upper", ["A", "É", "Ω"], ["a", "é", "１", "ǅ", "ᾈ"]],
  ["xdigit", ["0", "a", "F"], ["１", "Ａ", "g"]],
  ["space", [" ", "\t", "\n", "\u0085", "\u00a0", "\u2003", "\u2028"], ["a", "\ufeff"]],
  ["blank", [" ", "\t", "\u00a0", "\u2003"], ["\n", "\u0085", "\u2028"]],
  ["cntrl", ["\0", "\u007f", "\u0085"], ["a", "\u2028"]],
  ["graph", ["a", "中", "。", "😀", "\ue000", "\ufeff"], [" ", "\u00a0", "\u0085", "\u0378", "\ud800"]],
  ["print", ["a", "中", "😀", " ", "\u00a0", "\u2003"], ["\t", "\u0085", "\u2028", "\u0378", "\ud800"]],
  ["punct", ["!", "_", "。", "$", "😀"], ["a", "１", "\u0301", "\ue000", "\ufeff"]],
] as const) {
  for (const [characters, expected] of [[members, true], [nonmembers, false]] as const) {
    for (const character of characters) test(`jq [:${name}:] on ${JSON.stringify(character)}`, async () => {
      for (const negate of [false, true]) {
        const pattern = new Pattern(`^[${negate ? "^" : ""}[:${name}:]]$`, true, false, "jq");
        assert.equal(Boolean(await pattern.find(character, budget)), negate ? !expected : expected);
        assert.equal(Boolean(await pattern.tryFindSync(character, budget)), negate ? !expected : expected);
      }
    });
  }
}

test("jq explicit ASCII ranges stay ASCII", async () => {
  for (const [source, character] of [["[a-z]", "é"], ["[A-Z]", "Ω"], ["[0-9]", "１"]] as const) {
    assert.equal(await new Pattern(source, true, false, "jq").find(character, budget), undefined);
  }
});
