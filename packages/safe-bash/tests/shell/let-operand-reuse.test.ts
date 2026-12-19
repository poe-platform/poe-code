import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const length of [256, 257, 4097]) {
  test(`let prepares adjacent ${length}-character operands once per invocation`, async context => {
    const expression = ("x=1||" + "y+".repeat(124) + "y").padEnd(length);
    const { shell } = setup();
    context.after(() => shell.dispose());
    const includes = String.prototype.includes;
    let parses = 0;
    context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
      if (this === expression && search === "\\\n") parses++;
      return includes.call(this, search, position);
    });
    const result = await shell.exec(`for i in {1..2}; do let ${(`'${expression}' `).repeat(4)}; done; say "$x"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "1\n");
    assert.equal(parses, length <= 256 ? 1 : 2);
  });
}

test("let reuse evaluates live variables and assignments and replaces a changed operand", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const expression = "x+=++step".padEnd(257);
  const result = await shell.exec(`x=0; step=0; let '${expression}' '${expression}' 'step=10' '${expression}'; say "$x:$step"`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["14:11\n", "", 0]);
});

test("let reuse expands each operand again", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const expression = "x+=$((++step))".padEnd(257);
  const result = await shell.exec(`x=0; step=0; let '${expression}' '${expression}'; say "$x:$step"`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["3:2\n", "", 0]);
});

test("let reuse retains writes and diagnostics when a later evaluation fails", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const expression = "x=10/--divisor".padEnd(257);
  const result = await shell.exec(`divisor=2; let '${expression}' '${expression}'; say "$?:$x:$divisor"`);
  assert.equal(result.stdout, "1:10:0\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, `shell: line 1: let: ${expression}: division by 0 (error token is "${expression.slice(5)}")\n`);
});

test("let reused operands still consume the parse allowance", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const expression = ("x=1||" + "y+".repeat(124) + "y").padEnd(257);
  const source = `let ${(`'${expression}' `).repeat(3)}`;
  assert.equal((await shell.exec(source, { limits: { maxParseUnits: 2000 } })).exitCode, 0);
  await assert.rejects(shell.exec(source, { limits: { maxParseUnits: 1000 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});
