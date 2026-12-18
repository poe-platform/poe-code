import assert from "node:assert/strict";
import { test } from "node:test";
import { concatShellValues, shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { parseBraceWord, parseShell, parseShellUnit } from "../../src/shell/parser.js";
import { setup } from "./helpers.js";

for (const literal of ["界", "😀", "a界😀"]) {
  for (const repetitions of [256, 4096]) {
    test(`double-quoted ${literal} spans have bounded part accesses (${repetitions})`, () => {
      const value = literal.repeat(repetitions);
      const at = Array.prototype.at;
      let accesses = 0;
      Array.prototype.at = function (index) {
        const result = at.call(this, index);
        if (index === -1 && result?.kind === "text") accesses++;
        return result;
      };
      let script;
      try { script = parseShell(`: "${value}"`); }
      finally { Array.prototype.at = at; }
      const command = script.lists[0]?.pipelines[0]?.commands[0];
      assert.ok(command?.kind === "simple");
      assert.deepEqual(command.words[1]?.parts, [{ kind: "text", value, quoted: true }]);
      assert.ok(accesses <= 8, `${accesses} part accesses for ${value.length} code units`);
    });
  }
}

test("double-quoted astral spans preserve expansions, escapes and quote boundaries", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec([
    "v='two words'; set -- left right",
    'args "😀${v}界" "界$(say 😀)🚀" "😀`say 界`🚀"',
    'args "😀\\$v界\\`🚀\\\"界\\\\😀\\q" "界\\\n😀"',
    'args "😀$@界" "" "😀""界" {a,b}"😀${v}界"',
  ].join("; "));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [
    ["😀two words界", "界😀🚀", "😀界🚀"],
    ['😀$v界`🚀"界\\😀\\q', "界😀"],
    ["😀left", "right界", "", "😀界", "a😀two words界", "b😀two words界"],
  ].map(value => JSON.stringify(value)).join(""));
});

test("double-quoted byte sources preserve adjacent UTF-8 and invalid bytes", () => {
  const bytes = Uint8Array.of(0xe7, 0x95, 0x8c, 0xff, 0xf0, 0x9f, 0x98, 0x80, 0x61);
  const source = ': "' + String.fromCharCode(...bytes) + '"';
  const command = parseShellUnit(source, 0, false, true).script.lists[0]?.pipelines[0]?.commands[0];
  assert.ok(command?.kind === "simple");
  const values = command.words[1]!.parts.map(part => {
    assert.ok(part.kind === "text" && part.quoted);
    return part.byteValue ?? part.value;
  });
  assert.deepEqual(shellValueBytes(concatShellValues(values)), bytes);
});

test("double-quoted Unicode retains opaque values during source and brace parsing", () => {
  const source = '"😀X界"';
  const opaque = shellValueFromBytes(Uint8Array.of(0xff, 0x22, 0x24, 0x5c));
  const values = new Map([[source.indexOf("X"), opaque]]);
  const command = parseShellUnit(source, 0, false, new ParseBudget(), undefined, values).script.lists[0]?.pipelines[0]?.commands[0];
  assert.ok(command?.kind === "simple");
  for (const word of [command.words[0]!, parseBraceWord(source, values, new ParseBudget())]) {
    const parts = word.parts.map(part => {
      assert.ok(part.kind === "text" && part.quoted);
      return part.byteValue ?? part.value;
    });
    assert.ok(parts.includes(opaque));
    assert.deepEqual(shellValueBytes(concatShellValues(parts)), Uint8Array.of(
      0xf0, 0x9f, 0x98, 0x80, 0xff, 0x22, 0x24, 0x5c, 0xe7, 0x95, 0x8c,
    ));
  }
});
