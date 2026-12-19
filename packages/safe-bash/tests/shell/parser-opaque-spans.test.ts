import assert from "node:assert/strict";
import { test } from "node:test";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { parseShellUnit, type Script, type Word } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { setup } from "./helpers.js";

function words(script: Script) {
  const command = script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  return command.words;
}

function bytes(word: Word) {
  return word.parts.flatMap(part => {
    assert.equal(part.kind, "text");
    if (part.kind !== "text") throw new Error("Expected literal text");
    return [...shellValueBytes(part.byteValue ?? part.value)];
  });
}

for (const form of ["plain", "expanded", "quoted"] as const) {
  test(`${form} word lookups depend on mapped positions, not ASCII padding`, context => {
    for (const count of [1, 8]) {
      const lookups: number[] = [];
      for (const length of [64, 8192]) {
        const padding = "a".repeat(length);
        const literal = Array.from({ length: count }, () => `${padding}X`).join("") + padding;
        const source = `args ${form === "expanded" ? "${empty}" : ""}${form === "quoted" ? '"' + literal + '"' : literal} #X`;
        const values = new Map([...source].flatMap((char, offset) => char === "X" ? [[offset, shellValueFromBytes(Uint8Array.of(255))] as const] : []).reverse());
        const get = context.mock.method(values, "get");
        const { script, next } = parseShellUnit(source, 0, false, new ParseBudget(), undefined, values);
        lookups.push(get.mock.callCount());
        const word = words(script)[1]!;
        const text = { ...word, parts: word.parts.filter(part => part.kind === "text") };
        assert.deepEqual(bytes(text), [...Array.from({ length: count }, () => [...new TextEncoder().encode(padding), 255]).flat(), ...new TextEncoder().encode(padding)]);
        assert.equal(next, source.length);
        assert.ok(lookups.at(-1)! <= 16 * (count + 2), `${lookups.at(-1)} lookups for ${count} mapped word positions and ${length} padding`);
      }
      assert.equal(lookups[1], lookups[0]);
    }
  });
}

test("plain words keep their fast path with an opaque byte in a later comment", context => {
  for (const length of [64, 8192]) {
    const source = `true || : ${"a".repeat(length)} #X`;
    const values = new Map([[source.length - 1, shellValueFromBytes(Uint8Array.of(255))]]);
    const get = context.mock.method(values, "get");
    const parsed = parseShellUnit(source, 0, false, new ParseBudget(), undefined, values);
    assert.deepEqual(parsed, parseShellUnit(source));
    assert.ok(get.mock.callCount() <= 16, `${get.mock.callCount()} lookups for ${length} plain characters`);
  }
});

test("opaque spans preserve word boundaries and nested substitution offsets", () => {
  const source = 'args Xabc abcXdef abcX "XabcXdefX" $(args Xinner $(args deepXend)) <(args processXend) tailX';
  const values = new Map([...source].flatMap((char, offset) => char === "X" ? [[offset, shellValueFromBytes(Uint8Array.of(255))] as const] : []).reverse());
  const { script, next } = parseShellUnit(source, 0, false, new ParseBudget(), undefined, values);
  const parsed = words(script);
  const expected = (text: string) => [...text].flatMap(char => char === "X" ? [255] : [...new TextEncoder().encode(char)]);
  for (const [index, text] of [[1, "Xabc"], [2, "abcXdef"], [3, "abcX"], [4, "XabcXdefX"], [7, "tailX"]] as const) {
    assert.deepEqual(bytes(parsed[index]!), expected(text));
  }
  const substitution = parsed[5]!.parts[0]!;
  assert.equal(substitution.kind, "substitution");
  if (substitution.kind !== "substitution") throw new Error("Expected substitution");
  assert.deepEqual(bytes(words(substitution.script)[1]!), expected("Xinner"));
  const nested = words(substitution.script)[2]!.parts[0]!;
  assert.equal(nested.kind, "substitution");
  if (nested.kind !== "substitution") throw new Error("Expected nested substitution");
  assert.deepEqual(bytes(words(nested.script)[1]!), expected("deepXend"));
  const process = parsed[6]!.parts[0]!;
  assert.equal(process.kind, "process-substitution");
  if (process.kind !== "process-substitution") throw new Error("Expected process substitution");
  assert.deepEqual(bytes(words(process.script)[1]!), expected("processXend"));
  assert.equal(next, source.length);
});

test("eval keeps output unchanged with a padded skipped branch and trailing opaque comment", async () => {
  const { shell } = setup();
  try {
    const script = "status 0 || : " + "a".repeat(8192) + " #";
    const result = await shell.exec('for i in {1..5}; do eval "$script" $\'\\xff\'; done; say "$i"', { state: { cwd: "/", variables: { script } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "5\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});
