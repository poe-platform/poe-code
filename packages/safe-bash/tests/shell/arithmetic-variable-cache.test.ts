import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateArithmetic, parseArithmetic, prepareArithmetic } from "../../src/shell/arithmetic.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("unchanged variable arithmetic tokenizes once across loop iterations", async context => {
  const formula = "1||" + Array(1500).fill("y").join("+");
  const { shell } = setup({ env: { formula } });
  context.after(() => shell.dispose());
  const slice = String.prototype.slice;
  let identifiers = 0;
  context.mock.method(String.prototype, "slice", function (this: string, start: number, end?: number) {
    if (this === formula && end === start + 1 && this[start] === "y") identifiers++;
    return slice.call(this, start, end);
  });
  const result = await shell.exec('for i in {1..20}; do ((result=formula)); done; say "$result"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "1\n");
  assert.equal(identifiers, 1500);
});

test("cached variable arithmetic reads live dependencies, reassignment and mutations", () => {
  const program = prepareArithmetic("formula");
  const variables = { formula: "dependency + 3", dependency: "2" };
  assert.equal(evaluateArithmetic(program, variables), 5n);
  variables.dependency = "7";
  assert.equal(evaluateArithmetic(program, variables), 10n);
  variables.formula = "dependency * 3";
  assert.equal(evaluateArithmetic(program, variables), 21n);
  variables.formula = "dependency++";
  assert.equal(evaluateArithmetic(program, variables), 7n);
  assert.equal(evaluateArithmetic(program, variables), 8n);
  assert.equal(variables.dependency, "9");
  assert.equal(evaluateArithmetic(program, { formula: "dependency + 3", dependency: "20" }), 23n);
});

test("cached variable arithmetic charges every parse and respects cancellation", () => {
  const formula = "1||unread_budget_dependency";
  const measured = new ParseBudget();
  parseArithmetic(formula, 0, measured);
  const units = measured.admittedUnits;
  const program = prepareArithmetic("formula");
  const budget = new ParseBudget(units * 3);
  for (let iteration = 1; iteration <= 3; iteration++) {
    assert.equal(evaluateArithmetic(program, { formula }, budget), 1n);
    assert.equal(budget.admittedUnits, units * iteration);
  }
  assert.throws(() => evaluateArithmetic(program, { formula }, budget),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  assert.throws(() => evaluateArithmetic(program, { formula }, new ParseBudget(units - 1)), ShellLimitError);
  const controller = new AbortController();
  const reason = new Error("cancel variable arithmetic");
  controller.abort(reason);
  assert.throws(() => evaluateArithmetic(program, { formula }, new ParseBudget(units, controller.signal)),
    error => error === reason);
});

test("cached variable arithmetic preserves stricter syntax depth errors and admission", () => {
  const formula = "((((23+5))))";
  const program = prepareArithmetic("formula");
  const strict = () => new ParseBudget(1000, undefined, undefined, 2);
  const cold = strict();
  let message = "";
  assert.throws(() => evaluateArithmetic(program, { formula }, cold), error => {
    assert.ok(error instanceof Error);
    message = error.message;
    return true;
  });
  assert.equal(evaluateArithmetic(program, { formula }), 28n);
  const warm = strict();
  assert.throws(() => evaluateArithmetic(program, { formula }, warm), { message });
  assert.equal(warm.admittedUnits, cold.admittedUnits);
});

test("variable arithmetic preserves syntax errors, runtime errors and recursion", () => {
  const program = prepareArithmetic("formula");
  for (const [formula, message] of [
    ["changed=2, 1+", 'changed=2, 1+: arithmetic syntax error: operand expected (error token is "+")'],
    ["08", '08: value too great for base (error token is "08")'],
    ["5/divisor", '5/divisor: division by 0 (error token is "divisor")'],
    ["formula+1", "Arithmetic variable recursion"],
  ] as const) {
    for (let iteration = 0; iteration < 2; iteration++) {
      const variables = { formula, changed: "0", divisor: "0" };
      assert.throws(() => evaluateArithmetic(program, variables), { message });
      assert.equal(variables.changed, "0");
    }
  }
});

test("reentrant cached arithmetic keeps each subscript's write target", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    i=0; formula='items[i++]++'; items[0]=$formula; items[1]=4
    ((result=formula))
    say "$result:$i:\${items[0]}:\${items[1]}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "4:2:5:5\n");
});

test("variable arithmetic cache bounds retained entries and source length", context => {
  const program = prepareArithmetic("formula");
  const first = "1||bounded_first";
  const sources = [first, ...Array.from({ length: 64 }, (_, index) => `1||bounded_${index}`)];
  const slice = String.prototype.slice;
  let parses = 0;
  context.mock.method(String.prototype, "slice", function (this: string, start: number, end?: number) {
    if (this === first && start === 0) parses++;
    return slice.call(this, start, end);
  });
  for (const formula of sources) assert.equal(evaluateArithmetic(program, { formula }), 1n);
  assert.equal(evaluateArithmetic(program, { formula: first }), 1n);
  assert.equal(parses, 2);

  for (const length of [4096, 4097]) {
    const formula = "1||long_expression".padEnd(length);
    let longParses = 0;
    const spy = context.mock.method(String.prototype, "slice", function (this: string, start: number, end?: number) {
      if (this === formula && start === 0) longParses++;
      return slice.call(this, start, end);
    });
    for (let iteration = 0; iteration < 2; iteration++) assert.equal(evaluateArithmetic(program, { formula }), 1n);
    spy.mock.restore();
    assert.equal(longParses, length === 4096 ? 1 : 2);
  }
});
