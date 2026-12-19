import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateArithmetic, fastDecimalLiteral, parseArithmetic, prepareArithmetic } from "../../src/shell/arithmetic.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("decimal fast path retains exact signed 64-bit values and parse charges", () => {
  for (const text of [
    "10000000000000001", "100000000000000001", "1000000000000000001",
    "9223372036854775807", "9223372036854775808", "18446744073709551616",
    "-10000000000000001", "-9223372036854775808", "-9223372036854775809",
    "+10000000000000001", "+9223372036854775807", "+9223372036854775808",
    "0", "-0", "+0",
  ]) {
    const parsed = new ParseBudget();
    parseArithmetic(text, 0, parsed);
    const budget = new ParseBudget(parsed.admittedUnits);
    assert.equal(fastDecimalLiteral(text, budget), BigInt.asIntN(64, BigInt(text)), text);
    assert.equal(budget.admittedUnits, parsed.admittedUnits, text);
    assert.throws(() => fastDecimalLiteral(text, new ParseBudget(parsed.admittedUnits - 1)), ShellLimitError);
  }
});

test("large decimal admission and cancellation precede BigInt conversion", context => {
  const conversion = context.mock.method(globalThis, "BigInt", () => { throw new Error("unexpected conversion"); });
  assert.throws(() => fastDecimalLiteral("9223372036854775807", new ParseBudget(1)), ShellLimitError);
  const controller = new AbortController();
  const reason = new Error("cancel decimal conversion");
  controller.abort(reason);
  assert.throws(() => fastDecimalLiteral("-9223372036854775808", new ParseBudget(4, controller.signal)), error => error === reason);
  assert.equal(conversion.mock.callCount(), 0);
});

test("signed decimal variables preserve syntax depth limits", () => {
  const program = prepareArithmetic("value");
  for (const value of ["-9223372036854775808", "+9223372036854775807"]) {
    const budget = new ParseBudget(100, undefined, undefined, 1);
    assert.equal(fastDecimalLiteral(value, budget), undefined);
    assert.equal(budget.admittedUnits, 0);
    assert.throws(() => evaluateArithmetic(program, { value }, budget), {
      message: `${value}: arithmetic syntax error in expression (error token is "${value.slice(1)}")`,
    });
  }
});

test("decimal fast path leaves other arithmetic syntax to the parser", () => {
  const program = prepareArithmetic("value");
  for (const [text, expected] of [
    ["010", 8n], ["-010", -8n], ["+010", 8n], ["0x10", 16n], ["16#ff", 255n],
    ["10000000000000001+2", 10000000000000003n], [" 10000000000000001", 10000000000000001n],
    ["100000000000000000000", 7766279631452241920n],
  ] as const) {
    const budget = new ParseBudget();
    assert.equal(fastDecimalLiteral(text, budget), undefined, text);
    assert.equal(budget.admittedUnits, 0, text);
    assert.equal(evaluateArithmetic(program, { value: text }), expected, text);
  }
  for (const text of ["08", "-08", "+08", "+", "-", "10000000000000001x"]) {
    assert.equal(fastDecimalLiteral(text, new ParseBudget()), undefined, text);
    assert.throws(() => evaluateArithmetic(program, { value: text }));
  }
});

test("changing decimal counters never tokenize, including across both signed limits", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const starts = [10000000000000000n, 100000000000000000n, 1000000000000000000n,
    9223372036854775805n, -9223372036854775806n];
  const counters = new Set<string>();
  for (const start of starts) {
    const delta = start < 0n ? -1n : 1n;
    for (let i = 0n; i <= 8n; i++) counters.add(String(BigInt.asIntN(64, start + delta * i)));
  }
  const includes = String.prototype.includes;
  let parses = 0;
  context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
    if (search === "\\\n" && counters.has(this)) parses++;
    return includes.call(this, search, position);
  });
  for (const start of starts) {
    const operator = start < 0n ? "--" : "++";
    const delta = start < 0n ? -1n : 1n;
    const result = await shell.exec(`v=${start}; for ((i=0;i<2;i++)); do ((v${operator},v${operator},v${operator},v${operator})); done; say "$v:$((v))"`);
    const expected = String(BigInt.asIntN(64, start + 8n * delta));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}:${expected}\n`);
  }
  assert.equal(parses, 0);
});
