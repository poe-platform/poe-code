import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "../../src/contracts/index.js";
import { shellValueBytes } from "../../src/contracts/value.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("select batches buffered replies on timer-only hosts", async context => {
  const immediate = globalThis.setImmediate;
  Reflect.set(globalThis, "setImmediate", undefined);
  context.after(() => { Reflect.set(globalThis, "setImmediate", immediate); });
  const { shell, fs } = setup();
  context.after(() => shell.dispose());

  for (const count of [10, 200, 800]) await context.test(`${count} replies use one provider read`, async t => {
    await writeFuseFile(fs, "/answers", new TextEncoder().encode("1\n".repeat(count)));
    const reads = t.mock.method(fs, "read");
    const timers = t.mock.method(globalThis, "setTimeout");
    const result = await shell.exec(`PS3=""; i=0; select item in yes; do ((++i == ${count})) && break; done </answers; say "$i $item $REPLY"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${count} yes 1\n`);
    assert.equal(result.stderr, "1) yes\n");
    assert.equal(reads.mock.callCount(), 1);
    const turns = timers.mock.calls.filter(call => call.arguments[1] === 0).length;
    context.diagnostic(`${count} replies: ${turns} timer turns`);
    assert.ok(turns <= 2 + Math.ceil(count / 64), `${turns} timer turns for ${count} buffered replies`);
  });
});

for (const chunkSize of [1, 4096]) test(`select checkpoints count consumed bytes with ${chunkSize}-byte chunks`, async context => {
  const budget = new Budget(defaultLimits);
  const bytes = new TextEncoder().encode("\n".repeat(1024) + "\\\n".repeat(512) + "\\1\npartial\\");
  const source = { async *[Symbol.asyncIterator]() {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
  } };
  const input = new ShellInput(source, budget);
  const immediate = globalThis.setImmediate;
  const positions: number[] = [];
  context.mock.method(globalThis, "setImmediate", (callback: () => void) => {
    positions.push(input.position);
    return immediate(callback);
  });
  try {
    for (const expected of [...Array<string>(1024).fill(""), "1", "partial", ""]) {
      const allocation = budget.values.scope();
      try {
        const line = await input.selectLine(allocation);
        assert.deepEqual(shellValueBytes(line.value, allocation), new TextEncoder().encode(expected));
        assert.equal(line.terminated, input.position < bytes.length);
      } finally { allocation.close(); }
    }
    assert.ok(positions.includes(1024), "empty responses must share a byte checkpoint");
    assert.ok(positions.includes(2048), "escaped newlines must count towards checkpoints");
    assert.ok(positions.length <= 20, `${positions.length} turns for ${bytes.length} bytes`);
  } finally { await input.close(); budget.close(); budget.values.close(); }
});

for (const text of ["1\n".repeat(2048), "\n".repeat(4096), "x".repeat(4096), "\\\n".repeat(2048), "\0".repeat(4096)]) {
  test(`select preserves cancellation while consuming ${JSON.stringify(text.slice(0, 2))} input`, async context => {
    const immediate = globalThis.setImmediate;
    Reflect.set(globalThis, "setImmediate", undefined);
    context.after(() => { Reflect.set(globalThis, "setImmediate", immediate); });
    const controller = new AbortController();
    const reason = { cancelled: "buffered select" };
    const budget = new Budget(defaultLimits, controller.signal);
    const input = new ShellInput(toByteSource(text), budget);
    const abort = setTimeout(() => controller.abort(reason), 0);
    try {
      await assert.rejects(async () => {
        while (input.position < text.length) {
          const allocation = budget.values.scope();
          try { await input.selectLine(allocation); }
          finally { allocation.close(); }
        }
      }, error => error === reason);
      assert.equal(input.position, 1024);
    } finally {
      clearTimeout(abort);
      try { await assert.rejects(input.close(), error => error === reason); }
      finally { budget.close(); budget.values.close(); }
    }
  });
}
