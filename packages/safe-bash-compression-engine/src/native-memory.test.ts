import assert from "node:assert/strict";
import test from "node:test";
import { createCodec, loadRawCodecFactory } from "./codec-loader.js";
import type { RawCodecModule } from "./native/types.js";
import { CodecMemory } from "./native/memory.js";

for (const format of ["bzip2", "xz", "zstd"] as const) {
  for (const accepted of (format === "zstd" ? [0, 1] : [0, 1, 2])) test(`${format} preserves admission failure after ${accepted} reservations`, async () => {
    const reason = new Error("native storage denied");
    let live = 0, calls = 0;
    const memoryBudget = { reserve(bytes: number) {
      if (calls++ >= accepted) throw reason;
      live += bytes;
      return () => { live -= bytes; };
    } };
    let codec: Awaited<ReturnType<typeof createCodec>> | undefined;
    await assert.rejects((async () => {
      try {
        codec = await createCodec({ format, level: 1, decompress: false, memoryBudget }, new AbortController().signal);
        codec.step(Uint8Array.of(65), new Uint8Array(65536), false);
      } finally { try { codec?.close(); } catch { /* A trapped Wasm instance cannot be re-entered. */ } }
    })(), error => error === reason);
    assert.equal(live, 0);
  });

  test(`${format} reserves its actual backing storage until close`, async () => {
    const factory = await loadRawCodecFactory(format);
    let live = 0, peak = 0;
    const memoryBudget = { reserve(bytes: number) {
      live += bytes; peak = Math.max(peak, live);
      return () => { live -= bytes; };
    } };
    let module!: RawCodecModule;
    const codec = await createCodec({ format, level: 1, decompress: false, memoryBudget }, new AbortController().signal, (...args) => {
      module = factory(...args);
      return module;
    });
    try {
      assert.equal(live, module.memory.buffer.byteLength);
      codec.step(Uint8Array.of(65), new Uint8Array(65536), false);
      assert.equal(live, module.memory.buffer.byteLength);
      assert.ok(peak >= live);
    } finally { codec.close(); }
    assert.equal(live, 0);
    codec.close();
    assert.equal(live, 0);
  });
}

test("ArrayBuffer growth admits both buffers before copying and retires the old buffer", () => {
  let live = 0;
  const amounts: number[] = [];
  const storage = new CodecMemory({ reserve(bytes) {
    amounts.push(live + bytes); live += bytes;
    return () => { live -= bytes; };
  } });
  const memory = storage.create(65536, false);
  new Uint8Array(memory.buffer)[0] = 42;
  assert.equal(memory.grow(1), 1);
  assert.deepEqual(amounts, [65536, 3 * 65536]);
  assert.equal(live, 2 * 65536);
  assert.equal(new Uint8Array(memory.buffer)[0], 42);
  storage.close();
  assert.equal(live, 0);
});
