import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";

for (const terminated of [true, false]) {
  test(`source lines allocate one owned buffer per contiguous line (terminated=${terminated})`, async () => {
    const line = "a".repeat(4095) + "\n";
    const last = terminated ? line : "b".repeat(4096);
    const storage = new TextEncoder().encode(line + last);
    const budget = new Budget(defaultLimits);
    const input = new ShellInput(toByteSource(storage), budget, budget.signal);
    const OriginalUint8Array = globalThis.Uint8Array;
    let copies = 0;
    let buffers = 0;
    globalThis.Uint8Array = new Proxy(OriginalUint8Array, {
      construct(target, args) {
        if (args[0] instanceof OriginalUint8Array && args[0].length === 4096) copies++;
        if (args[0] === 4096) buffers++;
        return Reflect.construct(target, args);
      },
    });
    try {
      const first = await input.sourceLine();
      assert.equal(new TextDecoder().decode(first), line);
      assert.equal(input.position, 4096);
      assert.notEqual(first!.buffer, storage.buffer);
      first!.fill(0);
      const second = await input.sourceLine();
      assert.equal(new TextDecoder().decode(second), last);
      assert.equal(input.position, 8192);
      storage.fill(0);
      assert.equal(new TextDecoder().decode(second), last);
      assert.equal(await input.sourceLine(), undefined);
      assert.equal(copies, 2);
      assert.equal(buffers, 0);
    } finally {
      globalThis.Uint8Array = OriginalUint8Array;
      await input.close(); budget.close(); budget.values.close();
    }
  });
}

test("source lines assemble reused chunks and preserve unread bytes", async () => {
  const budget = new Budget(defaultLimits);
  const storage = new Uint8Array(3);
  const input = new ShellInput({ async *[Symbol.asyncIterator]() {
    yield new Uint8Array();
    storage.set([97, 0xc3, 0xa9]);
    yield storage;
    storage.set([98, 10, 99]);
    yield storage;
    storage.set([100, 0xff, 101]);
    yield storage;
  } }, budget, budget.signal);
  try {
    const first = await input.sourceLine();
    assert.deepEqual(first, Uint8Array.of(97, 0xc3, 0xa9, 98, 10));
    assert.equal(input.position, 5);
    first!.fill(0);
    assert.deepEqual(await input.sourceLine(), Uint8Array.of(99, 100, 0xff, 101));
    assert.equal(input.position, 9);
    assert.equal(await input.sourceLine(), undefined);
  } finally { await input.close(); budget.close(); budget.values.close(); }
});

test("empty source has no line", async () => {
  const budget = new Budget(defaultLimits);
  const input = new ShellInput(toByteSource(""), budget, budget.signal);
  try {
    assert.equal(await input.sourceLine(), undefined);
    assert.equal(input.position, 0);
  } finally { await input.close(); budget.close(); budget.values.close(); }
});
