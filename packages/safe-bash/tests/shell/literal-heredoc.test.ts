import assert from "node:assert/strict";
import { test } from "node:test";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { hereDocumentWords, parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { Runtime } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const length of [1025, 8193, 65536]) {
  test(`plain unquoted heredoc expands once per invocation at ${length} characters`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const expand = t.mock.method(Runtime.prototype, "valueWord");
    const result = await shell.exec(`f(){ read -r -n 1 v <<END\n${"a".repeat(length)}\nEND\n}\nfor i in a b c; do f; done; say "$v"`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a\n", ""]);
    assert.equal(expand.mock.calls.filter(call => call.arguments[2].nameExpansionContext === "document").length, 3);
  });
}

test("unquoted heredocs still expand current values, substitutions, and escapes", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const body = '$i:$(say "$i"):`say "$i"`:$((n+1)):\\$i:\\`:\\\\:é';
  const result = await shell.exec(`n=0; f(){ pass <<END\n${body}\nEND\n}\nfor i in a b; do f; ((++n)); done`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a:a:a:1:$i:`:\\:é\nb:b:b:2:$i:`:\\:é\n", ""]);
});

test("plain heredocs retain raw source bytes and opaque values", () => {
  const source = "pass <<END\nÿX\nEND\n";
  for (const opaque of [undefined, new Map([[source.indexOf("X"), shellValueFromBytes(Uint8Array.of(0x80, 0x24, 0x60, 0x5c))]])]) {
    const { script } = parseShellUnit(source, 0, false, new ParseBudget(), undefined, opaque, true);
    const command = script.lists[0]!.pipelines[0]!.commands[0]!;
    assert.equal(command.kind, "simple");
    if (command.kind !== "simple") throw new Error("Expected simple command");
    const document = command.redirects[0]!.document!;
    const bytes = [...hereDocumentWords(document, 1, false, [])].flatMap(word => word.parts.flatMap(part => {
      assert.equal(part.kind, "text");
      return part.kind === "text" ? [...shellValueBytes(part.byteValue ?? part.value)] : [];
    }));
    assert.deepEqual(bytes, opaque ? [0xff, 0x80, 0x24, 0x60, 0x5c, 10] : [0xff, 0x58, 10]);
  }
});

test("literal heredoc reuse charges each invocation and observes cancellation", () => {
  const { script } = parseShellUnit(`pass <<END\n${"a".repeat(4096)}\nEND\n`);
  const command = script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  const document = command.redirects[0]!.document!;
  const budget = new ParseBudget(4);
  for (let invocation = 0; invocation < 2; invocation++) {
    assert.equal([...hereDocumentWords(document, 1, false, [], budget)].length, 1);
  }
  assert.throws(() => [...hereDocumentWords(document, 1, false, [], budget)],
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  const controller = new AbortController();
  const cancelled = new ParseBudget(Infinity, controller.signal);
  const reason = new Error("cancel literal document");
  controller.abort(reason);
  assert.throws(() => [...hereDocumentWords(document, 1, false, [], cancelled)], error => error === reason);
});

test("plain unquoted heredocs retain expansion byte limits", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec(`pass <<END\n${"é".repeat(4096)}\nEND\n`, { limits: { maxExpansionBytes: 4096 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});
