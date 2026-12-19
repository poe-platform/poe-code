import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

function fixture(options: Parameters<typeof setup>[0] = {}) {
  const result = setup(options);
  for (const command of basicCommands()) result.commands.register(command);
  return result;
}

for (const iterations of [20, 200]) {
  test(`printf -v parses one destination for ${iterations} associative writes`, async t => {
    const { shell } = fixture();
    t.after(() => shell.dispose());
    const subscript = "${x}-".repeat(64) + "${i: -1}";
    const assign = t.mock.method(Runtime.prototype, "arrayAssignment");
    const result = await shell.exec(`declare -A a; x=key; for i in {1..${iterations}}; do printf -v 'a[${subscript}]' %s "$i"; done; say "\${#a[@]}"; for j in {0..9}; do say "\${a[${"key-".repeat(64)}$j]}"; done`);
    const values = [iterations, ...Array.from({ length: 9 }, (_, i) => iterations - 9 + i)];
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `10\n${values.join("\n")}\n`, ""]);
    const indices = assign.mock.calls.map(call => call.arguments[0])
      .flatMap(assignment => assignment.kind === "element" && assignment.index.source === subscript ? [assignment.index] : []);
    assert.equal(indices.length, iterations);
    assert.equal(new Set(indices.map(index => index.word)).size, 1);
  });
}

test("printf -v reevaluates arithmetic and command substitutions on every write", async t => {
  const { shell } = fixture();
  t.after(() => shell.dispose());
  const result = await shell.exec('i=0; for value in zero one two; do printf -v \'a[i++]\' %s "$value"; done; say "$i:${a[*]}"; for j in 2 0 1; do printf -v \'a[$(say "$j")]\' %s "changed$j"; done; say "${a[*]}"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "3:zero one two\nchanged0 changed1 changed2\n", ""]);
});

test("printf -v follows changing destinations and array types", async t => {
  const { shell } = fixture();
  t.after(() => shell.dispose());
  const result = await shell.exec('key=1; declare -A b; for target in \'a[$key]\' \'a[0]\' \'b[$key]\' \'b[other]\' scalar \'a[$key]\'; do printf -v "$target" %s "$target"; done; say "${a[*]}|${b[1]}|${b[other]}|$scalar"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a[0] a[$key]|b[$key]|b[other]|scalar\n", ""]);
});

for (const [name, source, stdout] of [
  ["locale", String.raw`for LC_ALL in C.UTF-8 C C.UTF-8; do printf -v "a[\$(value=\$'\\u00e9'; say \"\${#value}\")]" %s "$LC_ALL"; done` + '; say "${a[1]}|${a[6]}"', "C.UTF-8|C\n"],
  ["extglob", 'for mode in -s -u; do shopt "$mode" extglob; printf -v \'a[$(case x in @(x)) say 1;; esac)]\' %s "$mode"; done', ""],
  ["depth", 'f(){ printf -v \'a[$(say 1)]\' %s "$1"; say "${a[1]}"; }; f outer; (f child; (f nested)); f final', "outer\nchild\nnested\nfinal\n"],
] as const) {
  test(`printf -v respects subscript parsing changes in ${name}`, async t => {
    const { shell } = fixture();
    t.after(() => shell.dispose());
    const actual = await shell.exec(source);
    const printf = Runtime.prototype["printfBuiltin"];
    t.mock.method(Runtime.prototype, "printfBuiltin", function(this: Runtime, ...args: Parameters<typeof printf>) {
      Runtime["printfSubscripts"].delete(this.budget.parsing);
      return printf.apply(this, args);
    });
    const expected = await shell.exec(source);
    assert.deepEqual(actual, expected);
    assert.equal(actual.stdout, stdout);
    if (name === "extglob") assert.notEqual(actual.exitCode, 0);
    else assert.deepEqual([actual.exitCode, actual.stderr], [0, ""]);
  });
}

test("printf -v cache preserves parse charges and the exact limit boundary", async t => {
  const { shell } = fixture();
  t.after(() => shell.dispose());
  const source = 'for i in 1 2 3; do printf -v \'a[${index:-1}]\' %s "$i"; done; say "${a[1]}"';
  const printf = Runtime.prototype["printfBuiltin"];
  const uncached = t.mock.method(Runtime.prototype, "printfBuiltin", function(this: Runtime, ...args: Parameters<typeof printf>) {
    Runtime["printfSubscripts"].delete(this.budget.parsing);
    return printf.apply(this, args);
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
  assert.equal(actual.stdout, "3\n");
  assert.equal(admitted, maximum);
  await assert.rejects(shell.exec(source, { limits: { maxParseUnits: maximum - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("printf -v syntax stays local to its shell and special parameters remain live", async t => {
  let key = "zero";
  const { shell } = fixture({ extensions: [{
    name: "printf-key", syntax: { specialParameters: [{ name: "!" }] },
    create: () => ({
      builtins: [{ name: "change", execute: () => { key = "one"; return 0; } }],
      specialParameters: [{ name: "!", lookup: () => key }],
    }),
  }] });
  const { shell: ordinary } = fixture();
  t.after(() => shell.dispose());
  t.after(() => ordinary.dispose());
  const source = 'declare -A a; for i in 1 2; do printf -v \'a[$!]\' %s "$i"; change; done; say "${a[zero]} ${a[one]}"';
  const result = await shell.exec(source);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1 2\n", ""]);
  const unsupported = await ordinary.exec('printf -v \'a[$!]\' %s value');
  assert.equal(unsupported.exitCode, 2);
  assert.ok(unsupported.stderr.includes("unsupported indexed-array subscript"));
});
