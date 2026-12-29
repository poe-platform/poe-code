import { describe, expect, it } from "vitest";
import { matchRegex } from "./engine.js";
import { parseRegex } from "./parse.js";
import { dump, run } from "../../index.js";

// Current ECMA-262 MaybeSimpleCaseFolding and CharacterComplement fold
// property sets before complement/subtraction. Native engines may lag this rule.
describe("Unicode property simple case folding", () => {
  it.each([
    ["\\p{ASCII}", "ſ", true],
    ["\\p{ASCII}", "K", true],
    ["[\\p{ASCII}]", "ſ", true],
    ["[\\p{ASCII}]", "K", true],
    ["[\\p{Any}--\\p{ASCII}]", "ſ", false],
    ["[\\p{Any}--\\p{ASCII}]", "K", false],
    ["[\\p{gc=Lu}&&a]", "a", true],
    ...["[^\\p{ASCII}]", "\\P{ASCII}"].flatMap(source =>
      ["ſ", "K", "S", "k", "é", "É"].map(input => [source, input, input === "é" || input === "É"] as const)),
  ] as const)("folds /%s/iv for %s", (source, input, expected) => {
    expect(matchRegex(parseRegex(source, "iv"), input) !== null).toBe(expected);
  });

  it.each(["ſ", "K"])("leaves properties case sensitive without i: %s", input => {
    expect(matchRegex(parseRegex("\\p{ASCII}", "v"), input)).toBeNull();
  });

  it.each([
    ["\\P{Lowercase_Letter}", "u", "a", true],
    ["\\P{Lowercase_Letter}", "v", "a", false],
    ["[\\p{ASCII}&&\\P{Lowercase_Letter}]", "v", "S", false],
    ["[\\p{ASCII}--\\p{Lowercase_Letter}]", "v", "1", true],
    ["\\p{Uppercase_Letter}", "v", "ς", true],
    ["\\p{Uppercase_Letter}", "v", "ß", true],
    ["\\p{Uppercase_Letter}", "v", "𐐨", true],
    ["\\p{ASCII}", "v", "İ", false],
    ["\\p{ASCII}", "v", "ı", false],
    ["\\p{Surrogate}", "v", "\ud800", true],
    ["\\p{RGI_Emoji}", "v", "😀", true],
    ["[\\p{ASCII}&&[a-z]]", "v", "ſ", true],
  ] as const)("preserves folding and complement order for /%s/i%s on %s", (source, flags, input, expected) => {
    expect(matchRegex(parseRegex(source, `i${flags}`), input) !== null).toBe(expected);
  });

  it.each(["\\p{ASCII}", "[^\\p{ASCII}]", "\\P{ASCII}", "[\\p{Any}--\\p{ASCII}]"])(
    "keeps /%s/iv behavior across independent public restores", async pattern => {
      const source = `const re=new RegExp(${JSON.stringify(pattern)},'iv');const before=re.test('ſ');await 0;return [before,re.test('K')]`;
      const task = run(source), snapshot = JSON.parse(await dump(task));
      const expected = {ok: true, returnValue: [pattern === "\\p{ASCII}", pattern === "\\p{ASCII}"]};
      expect(await task).toMatchObject(expected);
      for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {snapshot})).toMatchObject(expected);
    });
});
