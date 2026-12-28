import assert from "node:assert/strict";
import test from "node:test";
import { Budget, Bytes } from "./budget.js";
import { defaultLimits } from "./options.js";

test("empty byte storage is reused without exposing it through views", async () => {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const first = new Bytes(budget);
  const second = new Bytes(budget);
  const storage = first["storage"];
  assert.ok(storage instanceof Uint8Array);
  assert.equal(second["storage"], storage);
  const view = first.view();
  assert.notEqual(view.buffer, storage.buffer);
  assert.notEqual(view.buffer, first.view().buffer);
  assert.notEqual(view.buffer, second.view().buffer);
  structuredClone(view.buffer, { transfer: [view.buffer] });
  assert.deepEqual(first.view(), new Uint8Array(0));
  assert.deepEqual(second.view(), new Uint8Array(0));
  for (const bytes of [first, second]) {
    await bytes.push(42);
    assert.deepEqual(bytes.view(), Uint8Array.of(42));
    assert.equal(bytes.capacity, 1);
    assert.equal(budget.retained, 1);
    bytes.free();
    assert.equal(bytes["storage"], storage);
    assert.equal(bytes.length, 0);
    assert.equal(budget.retained, 0);
    const freedView = bytes.view();
    structuredClone(freedView.buffer, { transfer: [freedView.buffer] });
    assert.deepEqual(bytes.view(), new Uint8Array(0));
    bytes.free();
    assert.equal(bytes["storage"], storage);
    assert.equal(budget.retained, 0);
  }
});

test("work exhaustion during growth retains ownership until cleanup", async () => {
  for (const maxWork of [1, 2]) {
    const budget = new Budget({ ...defaultLimits, maxWork }, new AbortController().signal);
    const bytes = new Bytes(budget);
    await bytes.push(1);
    assert.throws(() => bytes.push(2), /maxWork limit exceeded/);
    assert.equal(budget.retained, bytes.capacity);
    bytes.free();
    assert.equal(budget.retained, 0);
  }
});

test("byte storage keeps coercion, mutable views and capacity charges through small growth", async () => {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const bytes = new Bytes(budget);
  const values = [-1, 256, 257, 1.5, NaN, Infinity, -Infinity, 511, 42, 255, 128, 0, 7, 8, 9, 10, 11];
  const expected = Uint8Array.from(values);
  try {
    for (const [index, value] of values.entries()) {
      await bytes.push(value);
      const capacity = 2 ** Math.ceil(Math.log2(index + 1));
      assert.equal(bytes.capacity, capacity);
      assert.equal(budget.retained, capacity);
      assert.equal(bytes.at(index), expected[index]);
      assert.equal(bytes.at(capacity), undefined);
      if (index === 2 || index === 7 || index === 16) {
        const view = bytes.view();
        assert.deepEqual(view, expected.subarray(0, index + 1));
        view[0] = 13;
        assert.equal(bytes.at(0), 13);
        view[0] = expected[0]!;
        assert.equal(budget.retained, capacity);
      }
    }
    const view = bytes.view();
    bytes.pop();
    await bytes.push(255);
    assert.equal(view.at(-1), 255);
    bytes.free();
    assert.equal(budget.retained, 0);
    assert.equal(view.at(-1), 255);
    await bytes.push(23);
    assert.equal(budget.retained, 1);
    assert.notEqual(bytes.view().buffer, view.buffer);
    assert.equal(view.at(-1), 255);
  } finally { bytes.free(); }
});
