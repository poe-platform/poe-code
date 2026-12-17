import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeUtf8 } from "./input.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";

for (const text of ["", "a".repeat(2049), "é".repeat(2049), "a" + "é".repeat(2049), "😀".repeat(2049) + "é", "aé€😀".repeat(513)]) {
  test(`UTF-8 preserves text, code points and work across batches: ${text.length} units, ${text.codePointAt(0)}`, () => {
    const bytes = Buffer.from(text).toString("latin1");
    for (const fatal of [false, true, "surrogatepass", "javascript"] as const) {
      for (const points of [undefined, [42]]) {
        const budget = new Budget(resolveJqLimits(), new AbortController().signal);
        assert.equal(decodeUtf8(bytes, budget, fatal, points), text);
        if (points) assert.deepEqual(points, [42, ...Array.from(text, char => char.codePointAt(0)!)]);
        assert.equal(budget.currentSteps, Math.ceil(bytes.length / 1024));
      }
    }
  });
}

for (const [bytes, expected] of [
  ["\x80\xc0\xaf", "���"],
  ["\xe2\x82", "�"],
  ["\xf0\x9f\x98", "�"],
  ["\xe2\x82x", "�x"],
  ["\xe0\x80\x80", "�"],
  ["\xed\xa0\x80", "�"],
  ["\xf4\x90\x80\x80", "�"],
] as const) {
  test(`UTF-8 preserves malformed sequences and incomplete tails: ${JSON.stringify(bytes)}`, () => {
    const prefix = "é".repeat(1023);
    const input = Buffer.from(prefix).toString("latin1") + bytes;
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const points: number[] = [];
    assert.equal(decodeUtf8(input, budget, false, points), prefix + expected);
    assert.deepEqual(points, Array.from(prefix + expected, char => char.codePointAt(0)!));
    assert.equal(budget.currentSteps, Math.ceil(input.length / 1024));
    const fatalBudget = new Budget(resolveJqLimits(), new AbortController().signal);
    const fatalPoints: number[] = [];
    assert.throws(() => decodeUtf8(input, fatalBudget, true, fatalPoints), {
      name: "TypeError", message: "Invalid UTF-8 JSON code point",
    });
    assert.deepEqual(fatalPoints, Array.from(prefix, char => char.codePointAt(0)!));
    assert.equal(fatalBudget.currentSteps, Math.ceil(input.length / 1024));
  });
}

test("UTF-8 surrogatepass preserves surrogate code points across a batch tail", () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  const points: number[] = [];
  assert.equal(decodeUtf8("a".repeat(1023) + "\xed\xa0\x80", budget, "surrogatepass", points), "a".repeat(1023) + "\ud800");
  assert.equal(points.at(-1), 0xd800);
});

for (const prefix of ["", "a"]) {
  for (const char of ["é", "€", "😀"]) {
    test(`UTF-8 observes cancellation after crossing byte thresholds: prefix=${prefix.length}, ${char}`, () => {
      const controller = new AbortController();
      const reason = new Error("stop decoding");
      const budget = new Budget(resolveJqLimits(), controller.signal);
      const points: number[] = [];
      const bytes = Buffer.from(prefix + char.repeat(2049)).toString("latin1");
      let consumed = 0;
      points.push = (point: number) => {
        consumed += point < 128 ? 1 : Buffer.byteLength(String.fromCodePoint(point));
        if (consumed >= 1024) controller.abort(reason);
        return Array.prototype.push.call(points, point);
      };
      assert.throws(() => decodeUtf8(bytes, budget, false, points), error => error === reason);
      assert.ok(consumed <= 1027, `decoded ${consumed} bytes before observing cancellation`);
      assert.equal(budget.currentSteps, Math.ceil(bytes.length / 1024));
    });
  }
}

test("UTF-8 preserves already-aborted reasons and work-limit admission", () => {
  const reason = new Error("already stopped");
  for (const bytes of ["", "ascii", "\xc3\xa9", "\xff"]) {
    const budget = new Budget(resolveJqLimits(), AbortSignal.abort(reason));
    assert.throws(() => decodeUtf8(bytes, budget), error => error === reason);
    assert.equal(budget.currentSteps, 0);
  }
  const budget = new Budget(resolveJqLimits({ maxSteps: 1 }), new AbortController().signal);
  const points: number[] = [];
  assert.throws(() => decodeUtf8("\xc3\xa9".repeat(513), budget, false, points), JqLimitError);
  assert.deepEqual(points, []);
  assert.equal(budget.currentSteps, 2);
});
