import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateConditional, type ConditionalExpression } from "../../src/shell/conditional.js";
import { setup } from "./helpers.js";

test("default ordering does not scan operand byte lengths", async context => {
  const left = "a" + "x".repeat(4096), right = "b" + "x".repeat(4096);
  const { shell } = setup({ env: { LC_ALL: "C", a: left, b: right } });
  context.after(() => shell.dispose());
  const charCodeAt = String.prototype.charCodeAt;
  let tailVisits = 0;
  context.mock.method(String.prototype, "charCodeAt", function(this: string, index: number) {
    if (index > 0 && (this === left || this === right)) tailVisits++;
    return charCodeAt.call(this, index);
  });
  const result = await shell.exec('for ((i=0;i<4;i++)); do [[ $a < $b && $b > $a ]] || exit 1; done; say "$i"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "4\n", ""]);
  assert.equal(tailVisits, 0, "ordering must not walk operand tails for unlimited accounting");
});

test("finite ordering charges both UTF-8 operands even for equal and reversed values", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  const signal = new AbortController().signal;
  const exhausted = new Error("work exhausted");
  for (const [left, right, operator, expected] of [
    ["aé😀", "bé😀", "<", 0],
    ["bé😀", "aé😀", ">", 0],
    ["bé😀", "aé😀", "<", 1],
    ["aé😀", "bé😀", ">", 1],
    ["é😀", "é😀", "<", 1],
    ["é😀", "é😀", ">", 1],
  ] as const) {
    const expression: ConditionalExpression = {
      kind: "binary", operator,
      left: { parts: [{ kind: "text", value: left, quoted: false }], offset: 0 },
      right: { parts: [{ kind: "text", value: right, quoted: false }], offset: 0 },
    };
    const bytes = Buffer.byteLength(left) + Buffer.byteLength(right);
    for (const allowance of [bytes, bytes + 1]) {
      const work = { remaining: allowance, signal, exhausted: (): never => { throw exhausted; } };
      const result = evaluateConditional(expression, {
        fs, cwd: "/", signal, locale: "C", work,
        expand: async word => word === expression.left ? left : right,
        arithmetic: () => assert.fail("unexpected arithmetic"),
        present: () => assert.fail("unexpected variable lookup"),
        option: () => assert.fail("unexpected option lookup"),
        reference: () => assert.fail("unexpected reference lookup"),
      });
      if (allowance === bytes) {
        await assert.rejects(result, error => error === exhausted);
        assert.equal(work.remaining, bytes - 1);
      } else {
        assert.equal(await result, expected);
        assert.equal(work.remaining, 0);
      }
    }
  }
});

test("unlimited ordering checks cancellation after operand expansion", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("cancelled during expansion");
  const operand = { parts: [], offset: 0 };
  const encode = context.mock.method(TextEncoder.prototype, "encode");
  await assert.rejects(evaluateConditional({ kind: "binary", operator: "<", left: operand, right: operand }, {
    fs, cwd: "/", signal: controller.signal, locale: "C",
    work: { remaining: Infinity, signal: controller.signal, exhausted: () => assert.fail("work exhausted") },
    expand: async () => { controller.abort(reason); return "a"; },
    arithmetic: () => assert.fail("unexpected arithmetic"),
    present: () => assert.fail("unexpected variable lookup"),
    option: () => assert.fail("unexpected option lookup"),
    reference: () => assert.fail("unexpected reference lookup"),
  }), error => error === reason);
  assert.equal(encode.mock.callCount(), 0, "cancelled ordering must not encode operands for comparison");
});
