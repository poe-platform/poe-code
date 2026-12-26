import assert from "node:assert/strict";
import test from "node:test";
import { Runtime } from "../../src/shell/runtime.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("prompt transforms reuse syntax while expanding live variables", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const expand = t.mock.method(Runtime.prototype, "valueWord");
  const template = "${label}-${i}|".repeat(32);
  const result = await shell.exec(`p='${template}'; label=test; for i in 1 2 3; do say "\${p@P}"; done`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [0, [1, 2, 3].map(i => `test-${i}|`.repeat(32) + "\n").join(""), ""]);
  const words = expand.mock.calls.map(call => call.arguments[0])
    .filter(word => word.parts[0]?.kind === "variable" && word.parts[0].name === "label");
  assert.equal(words.length, 3);
  assert.equal(new Set(words).size, 1, "parse the unchanged prompt once");
});

test("prompt syntax follows decoded text and replaces a changed template", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const expand = t.mock.method(Runtime.prototype, "valueWord");
  const result = await shell.exec('i=live; for p in "$first" "$second" "$third" "$first"; do say "${p@P}"; done', {
    state: { cwd: "/", variables: { first: "$i\\n", second: "$i\n", third: "$i!" } },
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "live\n\nlive\n\nlive!\nlive\n\n", ""]);
  const words = expand.mock.calls.map(call => call.arguments[0])
    .filter(word => word.parts[0]?.kind === "variable" && word.parts[0].name === "i");
  assert.equal(words.length, 4);
  assert.equal(words[0], words[1], "equivalent decoded text shares syntax");
  assert.notEqual(words[1], words[2]);
  assert.notEqual(words[0], words[3], "only the last prompt is retained");
});

for (const [name, prompt, source, stdout, exitCode] of [
  ["arithmetic and command substitution effects", "$((++n)):$i:$(say $i)", 'n=0; for i in a b c; do say "${p@P}"; done; say "$n"', "1:a:a\n2:b:b\n3:c:c\n3\n", 0],
  ["diagnostic lines", "${MISSING}", 'set -u; MISSING=ok; say "${p@P}"\nunset MISSING\nsay "${p@P}"', "ok\n", 127],
  ["locale", "$(value=$'\\u00e9'; say \"${#value}\")", 'for LC_ALL in C.UTF-8 C C.UTF-8; do say "${p@P}"; done', "1\n6\n1\n", 0],
  ["extglob", "$(case x in @(x)) say yes;; esac)", 'for mode in -s -u; do shopt "$mode" extglob; say "${p@P}"; done', "yes\n", 127],
  ["substitution depth", "$i", 'i=outer; say "${p@P}"; (i=inner; say "${p@P}"); say "${p@P}"', "outer\ninner\nouter\n", 0],
] as const) {
  test(`reused prompt syntax preserves ${name}`, async t => {
    const { shell } = setup({ env: { p: prompt } });
    t.after(() => shell.dispose());
    const actual = await shell.exec(source);
    const transform = Runtime.prototype["transformValue"];
    t.mock.method(Runtime.prototype, "transformValue", function(this: Runtime, ...args: Parameters<typeof transform>) {
      this["promptWord"] = undefined;
      return transform.apply(this, args);
    });
    const expected = await shell.exec(source);
    assert.deepEqual(actual, expected);
    assert.equal(actual.stdout, stdout);
    assert.equal(actual.exitCode, exitCode, actual.stderr);
    if (name === "diagnostic lines") assert.ok(actual.stderr.includes("line 3:"), actual.stderr);
    else if (exitCode === 0) assert.equal(actual.stderr, "");
  });
}

test("prompt reuse preserves parameter nesting limits", async t => {
  const { shell } = setup({ env: { p: "${UNSET:-${UNSET:-ok}}" } });
  t.after(() => shell.dispose());
  const source = 'say "${p@P}"; say "${UNSET:-${p@P}}"';
  const actual = await shell.exec(source, { limits: { maxSyntaxDepth: 3 } });
  const transform = Runtime.prototype["transformValue"];
  t.mock.method(Runtime.prototype, "transformValue", function(this: Runtime, ...args: Parameters<typeof transform>) {
    this["promptWord"] = undefined;
    return transform.apply(this, args);
  });
  const expected = await shell.exec(source, { limits: { maxSyntaxDepth: 3 } });
  assert.deepEqual(actual, expected);
  assert.equal(actual.stdout, "ok\n");
  assert.equal(actual.exitCode, 2);
  assert.ok(actual.stderr.includes("Syntax nesting exceeds 3"), actual.stderr);
});

test("reused prompts retain every parse charge and enforce the limit", async t => {
  const { shell } = setup({ env: { p: "${i}-${UNSET:+inactive}" } });
  t.after(() => shell.dispose());
  const source = 'for i in a b c; do say "${p@P}"; done';
  const transform = Runtime.prototype["transformValue"];
  const uncached = t.mock.method(Runtime.prototype, "transformValue", function(this: Runtime, ...args: Parameters<typeof transform>) {
    this["promptWord"] = undefined;
    return transform.apply(this, args);
  });
  let admitted = 0;
  const admit = ParseBudget.prototype.admit;
  t.mock.method(ParseBudget.prototype, "admit", function(this: ParseBudget, units = 1) {
    admitted += units;
    return admit.call(this, units);
  });
  const expected = await shell.exec(source);
  const maximum = admitted;
  uncached.mock.restore();
  admitted = 0;
  const actual = await shell.exec(source, { limits: { maxParseUnits: maximum } });
  assert.deepEqual(actual, expected);
  assert.equal(actual.stdout, "a-\nb-\nc-\n");
  assert.equal(admitted, maximum);
  await assert.rejects(shell.exec(source, { limits: { maxParseUnits: maximum - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("prompt syntax stays in its runtime and extension values stay live", async t => {
  let value = "before";
  const { shell } = setup({ env: { p: "$!" }, extensions: [{
    name: "prompt-parameter", syntax: { specialParameters: [{ name: "!" }] },
    create: () => ({
      builtins: [{ name: "change", execute: () => { value = "after"; return 0; } }],
      specialParameters: [{ name: "!", lookup: () => value }],
    }),
  }] });
  const { shell: ordinary } = setup({ env: { p: "$!" } });
  t.after(() => shell.dispose());
  t.after(() => ordinary.dispose());
  const source = 'for i in 1 2; do say "${p@P}"; change; done';
  const expand = t.mock.method(Runtime.prototype, "valueWord");
  const result = await shell.exec(source);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "before\nafter\n", ""]);
  await shell.exec(source);
  const words = expand.mock.calls.map(call => call.arguments[0])
    .filter(word => word.parts[0]?.kind === "variable" && word.parts[0].name === "!");
  assert.equal(words.length, 4);
  assert.equal(words[0], words[1]);
  assert.equal(words[2], words[3]);
  assert.notEqual(words[0], words[2], "a new execution owns a new parsed prompt");
  const unsupported = await ordinary.exec(source);
  assert.equal(unsupported.exitCode, 2);
  assert.ok(unsupported.stderr.includes("Unsupported shell quoting or special parameter"));
});
