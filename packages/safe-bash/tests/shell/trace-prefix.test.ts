import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { Runtime } from "../../src/shell/runtime.js";

test("xtrace reuses the parsed inactive PS4 branch across loop iterations", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  t.after(() => shell.dispose());
  const expand = t.mock.method(Runtime.prototype, "valueWord");
  const prefix = "${UNSET:+" + "a".repeat(1000) + "}+ ";
  const result = await shell.exec(`PS4='${prefix}'; set -x; for i in a b c; do :; done`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "+ for i in a b c\n+ :\n".repeat(3));
  const words = expand.mock.calls.map(call => call.arguments[0]).filter(word => word.parts[0]?.kind === "variable" && word.parts[0].name === "UNSET");
  assert.equal(words.length, 6, "expand the prefix for every trace line");
  assert.equal(new Set(words).size, 1, "parse the unchanged prefix once");
});

test("PS4 and its referenced variables update within a traced loop", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  t.after(() => shell.dispose());
  const result = await shell.exec("PS4='$i '; set -x; for i in a b; do :; PS4='>$i '; :; done");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "a for i in a b\na :\na PS4='>$i '\n>a :\n>b for i in a b\n>b :\n>b PS4='>$i '\n>b :\n");
});

for (const [name, prefix, source] of [
  ["status and substitution side effects", "$((++n)):$?:$(false) ", "n=0; set -x; false; :; :; set +x; (( n == 4 ))"],
  ["diagnostic lines", "${MISSING} ", "set -ux\n:\n:\n"],
  ["nested trace depth", "${UNSET:-+} ", "set -x; :; (:; (:)); :"],
  ["locale changes", "${UNSET:-$'\\u00e9'} ", "set -x; :; LC_ALL=C; :; LC_ALL=C.UTF-8; :"],
  ["extended glob parsing", "$(case x in @(x)) :;; esac) ", "shopt -s extglob; set -x; :; shopt -u extglob; :"],
] as const) {
  test(`cached PS4 preserves ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PS4: prefix } });
    t.after(() => shell.dispose());
    const actual = await shell.exec(source);
    const trace = Runtime.prototype["trace"];
    t.mock.method(Runtime.prototype, "trace", function (this: Runtime, ...args: Parameters<typeof trace>) {
      this["tracePrefix"] = undefined;
      return trace.apply(this, args);
    });
    const expected = await shell.exec(source);
    assert.deepEqual(actual, expected);
  });
}

test("cached PS4 charges the full parse budget on every trace line", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PS4: "${UNSET:+inactive}+ " } });
  t.after(() => shell.dispose());
  const source = "set -x; for i in a b c; do :; done";
  const trace = Runtime.prototype["trace"];
  const uncached = t.mock.method(Runtime.prototype, "trace", function (this: Runtime, ...args: Parameters<typeof trace>) {
    this["tracePrefix"] = undefined;
    return trace.apply(this, args);
  });
  let admitted = 0;
  const admit = ParseBudget.prototype.admit;
  t.mock.method(ParseBudget.prototype, "admit", function (this: ParseBudget, units = 1) {
    admitted += units;
    return admit.call(this, units);
  });
  const expected = await shell.exec(source);
  const maximum = admitted;
  uncached.mock.restore();
  admitted = 0;
  const actual = await shell.exec(source, { limits: { maxParseUnits: maximum } });
  assert.deepEqual(actual, expected);
  assert.equal(admitted, maximum);
  await assert.rejects(shell.exec(source, { limits: { maxParseUnits: maximum - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("PS4 syntax belongs to its shell and special parameters expand each time", async t => {
  let value = "before";
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PS4: "$! " }, extensions: [{
    name: "trace-parameter", syntax: { specialParameters: [{ name: "!" }] },
    create: () => ({
      builtins: [{ name: "change", execute: () => { value = "after"; return 0; } }],
      specialParameters: [{ name: "!", lookup: () => value }],
    }),
  }] });
  const ordinary = new Shell({ fs: createMemoryFuseFileSystem(), env: { PS4: "$! " } });
  t.after(() => shell.dispose());
  t.after(() => ordinary.dispose());
  const expanded = await shell.exec("set -x; :; change; :");
  assert.equal(expanded.exitCode, 0);
  assert.equal(expanded.stderr, "before :\nbefore change\nafter :\n");
  const literal = await ordinary.exec("set -x; :; :");
  assert.equal(literal.exitCode, 2);
  assert.equal(literal.stderr, "shell: Unsupported shell quoting or special parameter at offset 1\n");
});
