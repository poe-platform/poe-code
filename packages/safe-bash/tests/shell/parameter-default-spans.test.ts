import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShell } from "../../src/shell/parser.js";
import { setup } from "./helpers.js";

for (const length of [256, 8192]) {
  test(`parameter defaults append spans instead of ${length} characters`, () => {
    const value = "A".repeat(length);
    const at = Array.prototype.at;
    let accesses = 0;
    Array.prototype.at = function (index) {
      const result = at.call(this, index);
      if (index === -1 && result?.kind === "text") accesses++;
      return result;
    };
    let script;
    try { script = parseShell(': ${missing:-' + value + '} tail'); }
    finally { Array.prototype.at = at; }
    const command = script.lists[0]?.pipelines[0]?.commands[0];
    assert.ok(command?.kind === "simple");
    const part = command.words[1]?.parts[0];
    assert.ok(part?.kind === "variable");
    assert.deepEqual(part.alternate?.parts, [{ kind: "text", value, quoted: false }]);
    assert.equal(part.alternate?.offset, 13);
    assert.equal(command.words[2]?.offset, length + 15);
    assert.ok(accesses <= 8, `${accesses} text part accesses for ${length} characters`);
  });
}

const cases = [
  ['value=${missing:-before${other:-middle}after}; args "$value"', ["beforemiddleafter"]],
  ['value=${missing:-before$(say middle)after}; args "$value"', ["beforemiddleafter"]],
  ['value=${missing:-before`say middle`after}; args "$value"', ["beforemiddleafter"]],
  ["value=${missing:-before\\}after\\$literal\"quoted}\"'single}'end}; args \"$value\"", ["before}after$literalquoted}single}end"]],
  ['value=${missing:-one \\ \t\n;|&()<>[]/two}; args "$value"', ["one  \t\n;|&()<>[]/two"]],
  ['args "${missing:-before\'inside}quote\'after}" tail', ["before'inside}quote'after", "tail"]],
  ['args ${missing:-one\\ two} ${missing:-"three four"} ${missing:-} tail', ["one two", "three four", "tail"]],
  ['args "${missing:-before${other:-middle}after}" "${missing:-界😀}"', ["beforemiddleafter", "界😀"]],
] as const;

for (const [source, expected] of cases) {
  test(`parameter default span boundaries: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify(expected));
  });
}

test("parameter default spans preserve nested offsets and line metadata", () => {
  const source = ': ${missing:-before\n${other:-inner}after} tail';
  const command = parseShell(source).lists[0]?.pipelines[0]?.commands[0];
  assert.ok(command?.kind === "simple");
  const part = command.words[1]?.parts[0];
  assert.ok(part?.kind === "variable" && part.alternate);
  assert.equal(part.alternate.offset, source.indexOf("before"));
  assert.equal(part.alternate.printedNewlines, 1);
  const nested = part.alternate.parts[1];
  assert.ok(nested?.kind === "variable" && nested.alternate);
  assert.equal(nested.line, 2);
  assert.equal(nested.alternate.offset, source.indexOf("inner"));
  assert.deepEqual(nested.alternate.parts, [{ kind: "text", value: "inner", quoted: false }]);
  assert.equal(command.words[2]?.offset, source.indexOf("tail"));
});
