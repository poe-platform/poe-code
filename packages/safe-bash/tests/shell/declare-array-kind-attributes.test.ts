import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const [name, initialize, declaration, assignment, before, after] of [
  ["indexed integer conversion", "x=(first last)", "declare -Ai x", "x[0]=2+3",
    'declare -a x=([0]="first" [1]="last")\n', 'declare -a x=([0]="2+3" [1]="last")\n'],
  ["indexed control", "x=(first last)", "declare -A x", "x[0]=2+3",
    'declare -a x=([0]="first" [1]="last")\n', 'declare -a x=([0]="2+3" [1]="last")\n'],
  ["associative integer conversion", "declare -A x=([key]=first)", "declare -ai x", "x[key]=2+3",
    'declare -A x=([key]="first" )\n', 'declare -A x=([key]="2+3" )\n'],
  ["associative control", "declare -A x=([key]=first)", "declare -a x", "x[key]=2+3",
    'declare -A x=([key]="first" )\n', 'declare -A x=([key]="2+3" )\n'],
  ["integer attribute removal", "declare -ai x=(7 9)", "declare -A +i x", "x[0]=2+3",
    'declare -ai x=([0]="7" [1]="9")\n', 'declare -ai x=([0]="5" [1]="9")\n'],
  ["case attribute replacement", "declare -au x=(first last)", "declare -Al x", "x[0]=MiXeD",
    'declare -au x=([0]="FIRST" [1]="LAST")\n', 'declare -au x=([0]="MIXED" [1]="LAST")\n'],
  ["quoted indexed compound initializer", "x=(first last)", 'declare -Ai "x=([key]=99)"', "x[0]=2+3",
    'declare -a x=([0]="first" [1]="last")\n', 'declare -a x=([0]="2+3" [1]="last")\n'],
  ["quoted associative compound initializer", "declare -A x=([key]=first)", 'declare -ai "x=(99)"', "x[key]=2+3",
    'declare -A x=([key]="first" )\n', 'declare -A x=([key]="2+3" )\n'],
] as const) {
  test(`rejected array kind preserves attributes and values: ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${initialize}; ${declaration} || { say "status=$?"; declare -p x; ${assignment}; }; declare -p x`);
    assert.equal(result.exitCode, 0);
    assert.ok(result.stderr.includes("cannot convert array kind"), result.stderr);
    assert.equal(result.stdout, `status=1\n${before}${after}`);
  });
}

for (const [declaration, stdout] of [
  ["local -a x; local -Ai x", 'status=1\ndeclare -a x=([0]="2+3")\ndeclare -a x=([0]="first" [1]="last")\n'],
  ["local -IAi x", 'status=1\ndeclare -a x=([0]="2+3" [1]="last")\ndeclare -a x=([0]="first" [1]="last")\n'],
] as const) {
  test(`rejected local array kind preserves inherited attributes: ${declaration}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`x=(first last); f() { ${declaration} || { say "status=$?"; x[0]=2+3; declare -p x; }; }; f; declare -p x`);
    assert.equal(result.exitCode, 0);
    assert.ok(result.stderr.includes("cannot convert array kind"), result.stderr);
    assert.equal(result.stdout, stdout);
  });
}
