import assert from "node:assert/strict";
import { test } from "node:test";
import { createBytePipe } from "./io.js";

test("pipe clears each consumed queue slot while preserving returned bytes", async () => {
  const pipe = createBytePipe({ highWaterMark: 4 });
  const queue = pipe as typeof pipe & { restChunks?: Uint8Array[]; restHead: number };
  const reader = pipe.endpoints!.read.readable[Symbol.asyncIterator]();
  try {
    for (let index = 0; index < 4; index++) await pipe.writable.write(Uint8Array.of(index));
    await pipe.close();
    for (let index = 0; index < 4; index++) {
      const result = await reader.next();
      assert.ok(!result.done);
      assert.deepEqual(result.value, Uint8Array.of(index));
      for (let offset = 0; offset < queue.restHead; offset++) {
        assert.equal(queue.restChunks?.[offset], undefined);
      }
    }
    assert.equal((await reader.next()).done, true);
  } finally { await pipe.abort(); }
});

test("a replenished pipe bounds queue backing without repeatedly copying a large live suffix", async () => {
  const pipe = createBytePipe({ highWaterMark: 4 });
  const queue = pipe as typeof pipe & { restChunks?: Uint8Array[]; restHead: number };
  const reader = pipe.endpoints!.read.readable[Symbol.asyncIterator]();
  let maximumLength = 0;
  try {
    for (let index = 0; index < 4; index++) await pipe.writable.write(Uint8Array.of(index));
    for (let index = 0; index < 4097; index++) {
      const result = await reader.next();
      assert.ok(!result.done);
      assert.equal(result.value[0], index % 256);
      assert.equal(pipe.readiness(), "ready");
      await pipe.writable.write(Uint8Array.of((index + 4) % 256));
      maximumLength = Math.max(maximumLength, queue.restChunks?.length ?? 0);
    }
    assert.ok(maximumLength <= 2048, `queue backing grew to ${maximumLength} entries`);
  } finally { await pipe.abort(); }

  const burst = createBytePipe({ highWaterMark: 4097 });
  const burstQueue = burst as typeof burst & { restChunks?: Uint8Array[]; restHead: number };
  const burstReader = burst.endpoints!.read.readable[Symbol.asyncIterator]();
  try {
    for (let index = 0; index < 4097; index++) await burst.writable.write(Uint8Array.of(index % 256));
    const backing = burstQueue.restChunks;
    for (let index = 0; index < 2048; index++) {
      const result = await burstReader.next();
      assert.ok(!result.done);
      assert.equal(result.value[0], index % 256);
      if (index === 1023) assert.ok(burstQueue.restChunks === backing);
    }
    assert.ok(burstQueue.restChunks !== backing);
    assert.equal(burstQueue.restHead, 0);
  } finally { await burst.abort(); }
});

for (const ending of ["sync-eof", "async-eof", "return", "sync-return", "pending-eof", "pending-abort", "endpoint-close", "failed-next", "failed-sync-next"] as const) {
  test(`pipe releases last synchronous chunk on ${ending}`, async () => {
    const pipe = createBytePipe();
    const endpoint = pipe.endpoints!.read;
    const reader = endpoint.readable[Symbol.asyncIterator]() as AsyncIterableIterator<Uint8Array> & {
      tryNextSync(): IteratorResult<Uint8Array> | undefined;
      syncReturn(): void;
      _syncResult?: unknown;
    };
    try {
      await pipe.writable.write(Uint8Array.of(42));
      const result = reader.tryNextSync();
      assert.deepEqual(result, { done: false, value: Uint8Array.of(42) });
      if (ending === "sync-eof" || ending === "async-eof") {
        await pipe.close();
        assert.equal((ending === "sync-eof" ? reader.tryNextSync() : await reader.next())?.done, true);
      } else if (ending === "return") await reader.return!();
      else if (ending === "sync-return") reader.syncReturn();
      else if (ending === "failed-next" || ending === "failed-sync-next") {
        await pipe.abort(new Error("cancelled"));
        if (ending === "failed-sync-next") assert.throws(() => reader.tryNextSync());
        else await assert.rejects(reader.next());
      } else {
        const pending = reader.next();
        if (ending === "pending-eof") { await pipe.close(); assert.equal((await pending).done, true); }
        else {
          const rejected = assert.rejects(pending);
          if (ending === "pending-abort") await pipe.abort(new Error("cancelled"));
          else await endpoint.close();
          await rejected;
        }
      }
      assert.equal(reader._syncResult, undefined);
      assert.deepEqual(result, { done: false, value: Uint8Array.of(42) });
    } finally { await pipe.abort(); }
  });
}
