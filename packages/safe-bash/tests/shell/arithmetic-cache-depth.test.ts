import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateArithmetic, prepareArithmetic } from "../../src/shell/arithmetic.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError, ShellSyntaxError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("cached arithmetic enforces a stricter caller's syntax depth", () => {
  const source = "((((7+3))))";
  const strict = () => new ParseBudget(1000, undefined, undefined, 2);
  const nesting = { reason: "Arithmetic nesting exceeds 2", offset: 2 };
  const cold = strict();
  assert.throws(() => prepareArithmetic(source, cold), nesting);
  const program = prepareArithmetic(source, new ParseBudget(1000, undefined, undefined, 32));
  assert.equal(evaluateArithmetic(program, {}), 10n);
  const warm = strict();
  assert.throws(() => prepareArithmetic(source, warm), nesting);
  assert.equal(warm.admittedUnits, cold.admittedUnits);
  assert.equal(prepareArithmetic(source, new ParseBudget(1000, undefined, undefined, 32)), program);
});

for (const [source, depth] of [
  ["7", 1],
  ["((((8+3))))", 6],
  ["!~9", 3],
  ["items[indices[offset[0]]]", 3],
  ["(((11+)))", 5],
  ["items[indices[offset[0]]", 3],
] as const) {
  test(`cached arithmetic preserves cold depth boundaries: ${source}`, () => {
    const strict = () => new ParseBudget(1000, undefined, undefined, depth - 1);
    let coldError: ShellSyntaxError | undefined;
    assert.throws(() => prepareArithmetic(source, strict()), error => {
      assert.ok(error instanceof ShellSyntaxError);
      assert.equal(error.reason, `Arithmetic nesting exceeds ${depth - 1}`);
      coldError = error;
      return true;
    });
    const program = prepareArithmetic(source);
    assert.equal(prepareArithmetic(source, new ParseBudget(1000, undefined, undefined, depth)), program);
    assert.throws(() => prepareArithmetic(source, strict()), {
      reason: coldError!.reason, offset: coldError!.offset,
    });
    assert.equal(prepareArithmetic(source), program);
  });
}

test("warm arithmetic retains parse costs and caller cancellation", () => {
  for (const source of ["19+4", "(((19+4)))", "(((19+)))"]) {
    const cold = new ParseBudget();
    const program = prepareArithmetic(source, cold);
    const units = cold.admittedUnits;
    const repeated = new ParseBudget(units * 3);
    for (let index = 0; index < 3; index++) {
      assert.equal(prepareArithmetic(source, repeated), program);
      assert.equal(repeated.admittedUnits, units * (index + 1));
      assert.throws(() => prepareArithmetic(source, new ParseBudget(units - 1)),
        error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
    }
    assert.throws(() => prepareArithmetic(source, repeated), ShellLimitError);
    const controller = new AbortController();
    const reason = new Error("arithmetic caller cancelled");
    controller.abort(reason);
    assert.throws(() => prepareArithmetic(source, new ParseBudget(units, controller.signal)),
      error => error === reason);
  }
});

test("arithmetic cache keeps its entry and source-length bounds across warm hits", () => {
  const sources = Array.from({ length: 65 }, (_, index) => `cache_depth_${index}+1`);
  const programs = sources.map(source => prepareArithmetic(source));
  let reused = 0;
  for (const [index, source] of sources.entries()) {
    const program = prepareArithmetic(source);
    if (program === programs[index]) reused++;
    for (const maxSyntaxDepth of [2, 8, 32]) {
      assert.equal(prepareArithmetic(source, new ParseBudget(1000, undefined, undefined, maxSyntaxDepth)), program);
    }
  }
  assert.ok(reused > 0 && reused <= 64, `${reused} retained programs`);
  for (const length of [256, 257]) {
    const source = "1".padEnd(length);
    const program = prepareArithmetic(source);
    assert.equal(prepareArithmetic(source) === program, length === 256);
  }
});

test("let rejects cached deep arithmetic across shell instances", async context => {
  const strict = setup({ limits: { maxSyntaxDepth: 2 } }).shell;
  const permissive = setup({ limits: { maxSyntaxDepth: 32 } }).shell;
  context.after(() => strict.dispose());
  context.after(() => permissive.dispose());
  const source = "let '((((13+3))))'";
  const cold = await strict.exec(source);
  assert.notEqual(cold.exitCode, 0);
  assert.ok(cold.stderr.includes("Arithmetic nesting exceeds 2"), cold.stderr);
  assert.equal((await permissive.exec(source)).exitCode, 0);
  const warm = await strict.exec(source);
  assert.equal(warm.exitCode, cold.exitCode);
  assert.equal(warm.stderr, cold.stderr);
  assert.equal(warm.stdout, "");
  assert.equal((await permissive.exec(source)).exitCode, 0);
  assert.equal((await strict.exec("let '13+3'")).exitCode, 0);
});
