import assert from "node:assert/strict";
import { test } from "node:test";
import { Runtime } from "../../src/shell/runtime.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const iterations of [4, 40]) {
  test(`indexed nameref syntax is parsed once for ${iterations} reads`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const key = "k".repeat(1024) + "0";
    const evaluate = t.mock.method(Runtime.prototype, "arrayIndex");
    const result = await shell.exec(`a=(zero one); declare -n ptr='a[${key}]'; for i in {1..${iterations}}; do ${key}=$((i%2)); say "$ptr"; done`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "one\nzero\n".repeat(iterations / 2), ""]);
    const indices = evaluate.mock.calls.map(call => call.arguments[1]).filter(index => index.source === key);
    assert.equal(indices.length, iterations);
    assert.equal(new Set(indices.map(index => index.word)).size, 1);
  });
}

test("cached nameref subscripts retain arithmetic and command substitution effects", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('a=(zero one two); i=0; declare -n ptr=\'a[i++]\'; for n in 1 2 3; do say "$ptr"; done; say "$i"; declare -n ptr=\'a[$(say "$j")]\'; for j in 2 0 1; do say "$ptr"; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "zero\none\ntwo\n3\ntwo\nzero\none\n", ""]);
});

test("a repeated expansion follows retargeted and chained namerefs", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('a=(zero one); b=(two three); declare -n inner; declare -n ptr=inner; for inner in "a[0]" "a[1]" "b[1]" "a[0]"; do say "$ptr"; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "zero\none\nthree\nzero\n", ""]);
});

for (const [name, source] of [
  ["locale", String.raw`a=(zero one two three four five six); declare -n ptr="a[\$(value=\$'\\u00e9'; say \"\${#value}\")]"; for LC_ALL in C.UTF-8 C C.UTF-8; do say "$ptr"; done`],
  ["extglob", 'a=(zero one); declare -n ptr=\'a[$(case x in @(x)) say 1;; esac)]\'; for mode in -s -u; do shopt "$mode" extglob; say "$ptr"; done'],
  ["depth", 'a=(zero one); declare -n ptr=\'a[$(say 1)]\'; f(){ say "$ptr"; }; f; (f; (f)); f'],
] as const) {
  test(`cached subscripts preserve parsing changes in ${name}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const actual = await shell.exec(source);
    const resolve = Runtime.prototype["resolveParameter"];
    t.mock.method(Runtime.prototype, "resolveParameter", function(this: Runtime, ...args: Parameters<typeof resolve>) {
      this["parameterSubscripts"].delete(args[0]);
      return resolve.apply(this, args);
    });
    const expected = await shell.exec(source);
    assert.deepEqual(actual, expected);
    if (name === "extglob") {
      assert.equal(actual.stdout, "one\n");
      assert.notEqual(actual.exitCode, 0);
    } else {
      assert.equal(actual.exitCode, 0, actual.stderr);
      assert.equal(actual.stderr, "");
      assert.equal(actual.stdout, name === "locale" ? "one\nsix\none\n" : "one\none\none\none\n");
    }
  });
}

test("cached nameref subscripts retain parse charges and limits", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const source = 'a=(zero one); declare -n ptr=\'a[${index:-1}]\'; for i in 1 2 3; do say "$ptr"; done';
  const resolve = Runtime.prototype["resolveParameter"];
  const uncached = t.mock.method(Runtime.prototype, "resolveParameter", function(this: Runtime, ...args: Parameters<typeof resolve>) {
    this["parameterSubscripts"].delete(args[0]);
    return resolve.apply(this, args);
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
  assert.equal(actual.stdout, "one\none\none\n");
  assert.equal(admitted, maximum);
  await assert.rejects(shell.exec(source, { limits: { maxParseUnits: maximum - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("subscript syntax belongs to its shell and special parameters stay dynamic", async t => {
  let index = "0";
  const { shell } = setup({ extensions: [{
    name: "subscript-parameter", syntax: { specialParameters: [{ name: "!" }] },
    create: () => ({
      builtins: [{ name: "change", execute: () => { index = "1"; return 0; } }],
      specialParameters: [{ name: "!", lookup: () => index }],
    }),
  }] });
  const { shell: ordinary } = setup();
  t.after(() => shell.dispose());
  t.after(() => ordinary.dispose());
  const source = 'a=(zero one); declare -n ptr=\'a[$!]\'; for i in 1 2; do say "$ptr"; change; done';
  const result = await shell.exec(source);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "zero\none\n", ""]);
  const unsupported = await ordinary.exec(source);
  assert.equal(unsupported.exitCode, 2);
  assert.ok(unsupported.stderr.includes("Unsupported shell quoting or special parameter"));
});
