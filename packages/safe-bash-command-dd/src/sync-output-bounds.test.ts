import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";
import { evalSyncDd } from "./sync.js";

for (const [name, size, seek] of [
  ["retained destination", 16385, 0],
  ["replacement extended by seek", 16384, 16384],
] as const) {
  test(`sync dd declines oversized ${name} before replacement allocation or write`, (t) => {
    const existing = new Uint8Array(size).fill(97);
    const input = bytes("x");
    const allocations: unknown[] = [];
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        allocations.push(args[0]);
        return Reflect.construct(target, args);
      },
    }));
    const write = t.mock.fn((_path: string, _data: Uint8Array) => true);
    assert.equal(evalSyncDd(input,
      ["of=/output", "conv=notrunc", "status=none", "bs=1", `seek=${seek}`],
      () => existing, write), undefined);
    assert.deepEqual(allocations, []);
    assert.equal(write.mock.callCount(), 0);
    assert.ok(existing.every(byte => byte === 97));
  });
}

test("sync dd preserves the suffix at the small destination limit", () => {
  let output: Uint8Array = new Uint8Array(16384).fill(97);
  assert.equal(evalSyncDd(bytes("x"),
    ["of=/output", "conv=notrunc", "status=none", "bs=1", "seek=1"],
    () => output, (_, data) => { output = data; return true; }), "");
  assert.equal(output.byteLength, 16384);
  assert.equal(output[0], 97);
  assert.equal(output[1], 120);
  assert.ok(output.subarray(2).every(byte => byte === 97));
});

test("sync dd bounds truncating seek replacements", (t) => {
  const existing = new Uint8Array(65537).fill(97);
  const input = bytes("x");
  const allocations: unknown[] = [];
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      allocations.push(args[0]);
      return Reflect.construct(target, args);
    },
  }));
  const read = t.mock.fn(() => existing);
  const write = t.mock.fn((_path: string, _data: Uint8Array) => true);
  for (const seek of [16384, 65536, 65537]) {
    assert.equal(evalSyncDd(input,
      ["of=/output", "status=none", "bs=1", `seek=${seek}`], read, write), undefined);
  }
  assert.deepEqual(allocations, []);
  assert.equal(write.mock.callCount(), 0);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(evalSyncDd(input,
    ["of=/output", "status=none", "bs=1", "seek=1"], read, write), "");
  assert.deepEqual(allocations, [2]);
  assert.deepEqual(write.mock.calls[0]?.arguments[1], bytes("ax"));
});

test("asynchronous dd preserves the large destination after sync declines", async (t) => {
  const fs = createMemoryFuseFileSystem();
  try {
    const existing = new Uint8Array(16385).fill(97);
    const args = ["of=/output", "conv=notrunc", "status=none"];
    await writeFuseFile(fs, "/output", existing);
    const write = t.mock.fn(() => true);
    assert.equal(evalSyncDd(bytes("x"), args, () => existing, write), undefined);
    assert.equal(write.mock.callCount(), 0);
    const result = await run(args, bytes("x"), { fs });
    assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
    existing[0] = 120;
    assert.deepEqual(await readFuseFile(fs, "/output"), existing);
  } finally {
    await fs.destroy();
  }
});
