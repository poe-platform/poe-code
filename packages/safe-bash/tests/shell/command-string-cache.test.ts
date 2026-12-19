import assert from "node:assert/strict";
import { test } from "node:test";
import { Runtime } from "../../src/shell/runtime.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { SourceLineIndex } from "../../src/shell/source-line-index.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("bash -c reuses syntax while arguments and child state stay local", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const body = 'say "$1:${local-unset}"; local=$1; shift; if [[ $1 == never ]]; then '
    + ': skipped;\n'.repeat(30) + 'fi';
  const indexes = new Set<SourceLineIndex>();
  const lineAt = SourceLineIndex.prototype.lineAt;
  context.mock.method(SourceLineIndex.prototype, "lineAt", function (this: SourceLineIndex, position: number) {
    if (this.source === body) indexes.add(this);
    return lineAt.call(this, position);
  });
  const run = context.mock.method(Runtime.prototype, "runUnit");
  const result = await shell.exec('for i in first second third; do bash -c "$body" worker "$i"; done', { env: { body } });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "first:unset\nsecond:unset\nthird:unset\n", ""]);
  const scripts = run.mock.calls.filter(call => call.arguments[2].scriptName === "worker").map(call => call.arguments[0]);
  assert.equal(scripts.length, 3);
  assert.equal(new Set(scripts).size, 1);
  assert.equal(indexes.size, 1);
});

test("bash -c cache hits recharge parsing and enforce the remaining budget", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let admitted = 0;
  const admit = ParseBudget.prototype.admit;
  context.mock.method(ParseBudget.prototype, "admit", function (this: ParseBudget, units = 1) {
    admitted += units;
    return admit.call(this, units);
  });
  const source = 'for i in 1 2 3; do bash -c "say budget-\\$1" worker "$i"; done';
  const cold = await shell.exec(source);
  const maximum = admitted;
  admitted = 0;
  const warm = await shell.exec(source, { limits: { maxParseUnits: maximum } });
  assert.deepEqual([warm.exitCode, warm.stdout, warm.stderr], [0, "budget-1\nbudget-2\nbudget-3\n", ""]);
  assert.deepEqual(warm, cold);
  assert.equal(admitted, maximum);
  await assert.rejects(shell.exec(source, { limits: { maxParseUnits: maximum - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("bash -c distinguishes locale and extglob settings", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const body = "say $'\\u00e9'";
  for (const [locale, expected] of [["C", "\\u00E9\n"], ["C.UTF-8", "é\n"], ["C", "\\u00E9\n"]] as const) {
    const result = await shell.exec('LC_ALL=$locale bash -c "$body"', { env: { locale, body } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
  }
  for (const enabled of [true, false, true]) {
    const result = await shell.exec(`bash ${enabled ? "-O extglob " : ""}-c 'args @(a|b)'`);
    if (enabled) assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["@(a|b)"]', ""]);
    else {
      assert.equal(result.exitCode, 2);
      assert.ok(result.stderr.includes("syntax error"), result.stderr);
    }
  }
});

for (const [body, stdout] of [
  ['shopt -s expand_aliases; alias next="say $1"\nnext\nalias next="say changed"\nnext', "current\nchanged\n"],
  ["shopt -s extglob\nargs @(a|b)", '["@(a|b)"]'],
  ["LC_ALL=C\nsay $'\\u00e9'\nLC_ALL=C.UTF-8\nsay $'\\u00e9'", "\\u00E9\né\n"],
] as const) {
  test(`bash -c applies syntax changes between input units: ${body}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    for (let run = 0; run < 2; run++) {
      const result = await shell.exec('bash -c "$body" worker current', { env: { body } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
  });
}

test("bash -c retains warnings, verbose input and later syntax failures", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (let run = 0; run < 2; run++) {
    const warning = await shell.exec('bash -c "$body" worker', { env: { body: "pass <<EOF\nbody\n" } });
    assert.deepEqual([warning.exitCode, warning.stdout], [0, "body\n"]);
    assert.equal(warning.stderr.split("worker: warning:").length - 1, 1, warning.stderr);
    const verbose = await shell.exec("bash -vc 'say cached-verbose'");
    assert.deepEqual([verbose.exitCode, verbose.stdout, verbose.stderr], [0, "cached-verbose\n", "say cached-verbose\n"]);
    const failure = await shell.exec('bash -c "$body" worker', { env: { body: "say before-error\n)" } });
    assert.deepEqual([failure.exitCode, failure.stdout], [2, "before-error\n"]);
    assert.ok(failure.stderr.includes("worker: -c: line 2:"), failure.stderr);
  }
});

test("bash -c keeps custom syntax and extension values separate", async context => {
  let value = "first";
  const { shell } = setup({ extensions: [{
    name: "child-parameter", syntax: { specialParameters: [{ name: "!" }] },
    create: () => ({ builtins: [], specialParameters: [{ name: "!", lookup: () => value }] }),
  }] });
  const { shell: ordinary } = setup();
  context.after(() => shell.dispose());
  context.after(() => ordinary.dispose());
  const source = 'bash -c \'say "$!"\'';
  for (const next of ["first", "second"]) {
    value = next;
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${next}\n`, ""]);
  }
  const result = await ordinary.exec(source);
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("syntax error"), result.stderr);
});

test("bash -c cannot reuse syntax admitted at a higher depth limit", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const source = "bash -c '{ { { say nested-child; }; }; }'";
  const warm = await shell.exec(source, { limits: { maxSyntaxDepth: 32 } });
  assert.deepEqual([warm.exitCode, warm.stdout, warm.stderr], [0, "nested-child\n", ""]);
  const limited = await shell.exec(source, { limits: { maxSyntaxDepth: 1 } });
  assert.deepEqual([limited.exitCode, limited.stdout], [2, ""]);
  assert.ok(limited.stderr.includes("syntax error"), limited.stderr);
});
