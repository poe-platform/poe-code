import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateArithmeticReferences, parseArithmetic, prepareArithmetic } from "../../src/shell/arithmetic.js";
import { evaluateArithmeticSync } from "../../src/shell/sync-extra-evaluators.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("literal products and sums collapse inside a changing accumulation", () => {
  const terms = Array.from({ length: 1000 }, (_, index) => `${index + 1}*7`).join("+");
  const source = `s+=i+(${terms})`;
  const tree = parseArithmetic(source);
  assert.equal(tree.kind, "binary");
  if (tree.kind !== "binary" || tree.right.kind !== "binary") assert.fail("expected dynamic accumulation");
  assert.equal(tree.right.right.kind, "literal");
  assert.deepEqual(tree.right.right, { kind: "literal", value: 3503500n, start: 5 });
});

test("safe binary literal operations fold with signed wrapping at each operation", () => {
  for (const [source, value] of [
    ["1+2*7", 15n], ["3-7", -4n], ["1<<63", -9223372036854775808n],
    ["(1<<63)>>63", -1n], ["7&3", 3n], ["4|3", 7n], ["7^3", 4n],
    ["2==2", 1n], ["2!=2", 0n], ["2<3", 1n], ["2<=2", 1n], ["2>3", 0n], ["2>=2", 1n],
    ["(9223372036854775807+1)<0", 1n],
    ["(9223372036854775807*2)>>1", -1n],
  ] as const) {
    assert.deepEqual(parseArithmetic(source, 11), { kind: "literal", value, start: 11 }, source);
  }
});

test("folding retains token and node admission on cold and cached parses", () => {
  const source = "(17*7+18*7)";
  for (let attempt = 0; attempt < 2; attempt++) {
    const budget = new ParseBudget(17);
    prepareArithmetic(source, budget);
    assert.equal(budget.admittedUnits, 17);
    assert.throws(() => prepareArithmetic(source, new ParseBudget(16)), ShellLimitError);
  }
});

for (const evaluate of [evaluateArithmeticSync, evaluateArithmeticReferences]) {
  test(`${evaluate.name} keeps dynamic reads, writes, skipped errors and diagnostic offsets`, async () => {
    const variables: Record<string, string> = { i: "0", s: "0" };
    const references = {
      resolve: (name: string) => name,
      read: (name: string) => variables[name],
      write(name: string, value: string) { variables[name] = value; },
    };
    const program = prepareArithmetic("s+=i+++(1*7+2*7)");
    for (let index = 0; index < 4; index++) await evaluate(program, references, new ParseBudget());
    assert.deepEqual(variables, { i: "4", s: "90" });
    for (const [source, expected] of [
      ["0 && (1/(2-2))", 0n], ["1 || (1%(2-2))", 1n],
      ["1 ? 2*7 : 2**(1-2)", 14n], ["0 ? 1/0 : 3*7", 21n],
      ["(9223372036854775807+1)/2", -4611686018427387904n],
    ] as const) {
      assert.equal(await evaluate(prepareArithmetic(source), references, new ParseBudget()), expected, source);
    }
    for (const [source, message] of [
      ["3/(2-2)", '3/(2-2): division by 0 (error token is "(2-2)")'],
      ["2**(1-2)", '2**(1-2): exponent less than 0 (error token is "(1-2)")'],
      ["(1+2)=4", '(1+2)=4: attempted assignment to non-variable (error token is "=4")'],
    ]) {
      await assert.rejects(async () => evaluate(prepareArithmetic(source!), references, new ParseBudget()), { message });
    }
  });
}

test("shell loops reuse folded constants while the index changes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('s=0; for ((i=0;i<8;i++)); do ((s+=i+(1*7+2*7+3*7))); done; say "$s"');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["364\n", "", 0]);
});
