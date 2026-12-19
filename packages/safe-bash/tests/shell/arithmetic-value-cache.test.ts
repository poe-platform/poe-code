import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateArithmeticReferences, prepareArithmetic, type ArithmeticReferences } from "../../src/shell/arithmetic.js";
import { evaluateArithmeticSync } from "../../src/shell/sync-extra-evaluators.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const evaluate of [evaluateArithmeticSync, evaluateArithmeticReferences]) {
  for (const count of [12, 28, 100]) {
    test(`${evaluate.name} reads shared arithmetic dependencies once: ${count}`, async () => {
      const variables: Record<string, string> = { f0: "0", f1: "1" };
      let previous = 0n;
      let expected = 1n;
      for (let index = 2; index <= count; index++) {
        variables[`f${index}`] = `f${index - 1}+f${index - 2}`;
        [previous, expected] = [expected, BigInt.asIntN(64, previous + expected)];
      }
      let reads = 0;
      const references = {
        stableReads: true,
        resolve: (name: string) => name,
        read(name: string) {
          assert.ok(++reads <= count + 2, `${reads} reads for ${count + 1} dependencies`);
          return variables[name];
        },
        write(name: string, value: string) { variables[name] = value; },
      };
      const program = prepareArithmetic(`f${count}`);
      assert.equal(await evaluate(program, references, new ParseBudget()), expected);
      variables.f1 = "0";
      reads = 0;
      assert.equal(await evaluate(program, references, new ParseBudget()), 0n);
      if (count === 100) {
        reads = 0;
        await assert.rejects(async () => evaluate(program, references, new ParseBudget(Number.MAX_SAFE_INTEGER)), ShellLimitError);
      }
    });
  }
}

test("shell expansion reads the shared dependency graph once", async context => {
  const create = Runtime.prototype["createSyncArithRefs"];
  let reads = 0;
  context.mock.method(Runtime.prototype, "createSyncArithRefs", function (this: Runtime, ...args: Parameters<typeof create>) {
    const references: ArithmeticReferences = create.apply(this, args);
    const read = references.read;
    references.read = name => { reads++; return read(name); };
    return references;
  });
  const variables: Record<string, string> = { f0: "0", f1: "1" };
  for (let index = 2; index <= 28; index++) variables[`f${index}`] = `f${index - 1}+f${index - 2}`;
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('say "$((f28))"', { state: { cwd: "/", variables } });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["317811\n", "", 0]);
  assert.ok(reads >= 29 && reads <= 30, `${reads} reads for 29 variables`);
});

test("arithmetic value reuse retains parse admission and cancellation", () => {
  const variables: Record<string, string> = { formula: "leaf+leaf", leaf: "2+3" };
  const references = {
    stableReads: true,
    resolve: (name: string) => name,
    read: (name: string) => variables[name],
    write(name: string, value: string) { variables[name] = value; },
  };
  const program = prepareArithmetic("formula+formula");
  const uncached = new ParseBudget();
  evaluateArithmeticSync(program, { ...references, stableReads: false }, uncached);
  const cached = new ParseBudget(uncached.admittedUnits);
  assert.equal(evaluateArithmeticSync(program, references, cached), 20n);
  assert.equal(cached.admittedUnits, uncached.admittedUnits);
  assert.throws(() => evaluateArithmeticSync(program, references, new ParseBudget(uncached.admittedUnits - 1)), ShellLimitError);
  const controller = new AbortController();
  const reason = new Error("cancel cached arithmetic");
  let formulas = 0;
  assert.throws(() => evaluateArithmeticSync(program, {
    ...references,
    resolve(name) {
      if (name === "formula" && ++formulas === 2) controller.abort(reason);
      return name;
    },
  }, new ParseBudget(undefined, controller.signal)), error => error === reason);
});

test("arithmetic keeps dynamic reference providers live", async () => {
  for (const evaluate of [evaluateArithmeticSync, evaluateArithmeticReferences]) {
    let reads = 0;
    const references = {
      resolve: (name: string) => name,
      read: (name: string) => name === "formula" ? "tick+0" : String(++reads),
      write() { assert.fail("unexpected write"); },
    };
    assert.equal(await evaluate(prepareArithmetic("formula+formula"), references, new ParseBudget()), 3n);
    assert.equal(reads, 2);
  }
});

test("shell arithmetic reuses pure values without hiding live effects or diagnostics", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const [source, expected] of [
    ['i=1; v="i++"; say "$((v+v)) $i"', "3 3\n"],
    ['i=1; v="i+1"; say "$((v+(i=3)+v))"', "9\n"],
    ['i=1; v="i+1"; say "$((v+i+++v))"', "6\n"],
    ['i=1; v="i+1"; say "$((v+(i+=2)+v))"', "9\n"],
    ['i=1; v="i+1"; w=v; say "$((w+(i=3)+w))"', "9\n"],
    ['i=1; v="0 && i++"; say "$((v+v)) $i"', "0 1\n"],
    ['i=1; v="i+1"; say "$((v))"; i=3; say "$((v))"', "2\n4\n"],
    ['a=(4 5); i=0; v="a[i++]"; say "$((v+v)) $i"', "9 2\n"],
    ['i=1; v="i+1"; a=(7); say "$((v+a[i=0]+v)) $i"', "10 0\n"],
    ['RANDOM=123; v=RANDOM; result=$((v+v)); RANDOM=123; expected=$((RANDOM+RANDOM)); say "$((result==expected))"', "1\n"],
  ]) {
    const result = await shell.exec(source!);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [expected, "", 0], source);
  }
  for (const [source, diagnostic] of [
    ['v=w; w=v; say "$((v+v))"', "Arithmetic variable recursion"],
    ['i=2; v="4/i"; say "$((v+(i=0)+v))"', '4/i: division by 0 (error token is "i")'],
  ]) {
    const result = await shell.exec(source!);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(diagnostic!), result.stderr);
  }
});
