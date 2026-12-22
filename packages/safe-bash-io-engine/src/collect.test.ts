import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { type ByteSource, toByteSource } from "safe-bash-contracts";
import { collect } from "./internal.js";

test("collect rejects pre-aborted empty input without opening the source", async () => {
  const reason = new Error("cancelled before reading");
  let opened = false;
  const source: ByteSource = {
    [Symbol.asyncIterator]() {
      opened = true;
      return { next: async () => ({ done: true, value: undefined }) };
    },
  };
  await assert.rejects(collect(source, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(opened, false);
});

test("collect rejects cancellation at EOF", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled at EOF");
  const source: ByteSource = {
    [Symbol.asyncIterator]() {
      return { next: async () => {
        controller.abort(reason);
        return { done: true, value: undefined };
      } };
    },
  };
  await assert.rejects(collect(source, controller.signal), error => error === reason);
});

test("collect cancels a pending read and retires the source", { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled during reading");
  let start!: () => void;
  let finish!: (result: IteratorResult<Uint8Array>) => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const pending = new Promise<IteratorResult<Uint8Array>>(resolve => { finish = resolve; });
  let returns = 0;
  const source: ByteSource = {
    [Symbol.asyncIterator]() {
      return {
        next() { start(); return pending; },
        async return() { returns++; return { done: true, value: undefined }; },
      };
    },
  };
  const collecting = collect(source, controller.signal);
  const rejected = assert.rejects(collecting, error => error === reason);
  await started;
  controller.abort(reason);
  try {
    assert.equal(await Promise.race([rejected.then(() => true), setImmediate(false)]), true);
    assert.equal(returns, 1);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  } finally {
    finish({ done: true, value: undefined });
  }
});

test("collect preserves empty success, chunk ownership and the byte limit", async () => {
  const signal = new AbortController().signal;
  assert.deepEqual(await collect(toByteSource(""), signal, 0), new Uint8Array());
  async function* chunks(): ByteSource {
    const chunk = Uint8Array.of(1, 2);
    yield chunk;
    chunk.set([3, 4]);
    yield chunk;
  }
  assert.deepEqual(await collect(chunks(), signal, 4), Uint8Array.of(1, 2, 3, 4));
  let closed = false;
  async function* oversized(): ByteSource {
    try { yield Uint8Array.of(1, 2); }
    finally { closed = true; }
  }
  await assert.rejects(collect(oversized(), signal, 1), {
    code: "EFBIG", message: "EFBIG: buffer limit exceeded (1 bytes)",
  });
  assert.equal(closed, true);
});

test("collect bounds allocations for fragmented input and empty reads", async t => {
  const borrowed = Uint8Array.of(65);
  const empty = new Uint8Array();
  let allocations = 0;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      allocations++;
      return Reflect.construct(target, args);
    },
  }));
  async function* fragments(): ByteSource {
    for (let index = 0; index < 8193; index++) {
      yield empty;
      yield borrowed;
    }
    borrowed.fill(0);
  }
  const result = await collect(fragments(), new AbortController().signal);
  assert.equal(result.length, 8193);
  assert.ok(result.every(byte => byte === 65));
  assert.ok(allocations < 32, `8193 one-byte reads allocated ${allocations} arrays`);
});

test("collect owns reused offset views and returns exact storage across page boundaries", async () => {
  const expected = new TextEncoder().encode("雪".repeat(2731));
  for (const width of [1, 17, 4095, 4096, 4097, 8192, expected.length]) {
    const borrowed = new Uint8Array(width + 6);
    async function* fragments(): ByteSource {
      try {
        for (let offset = 0; offset < expected.length; offset += width) {
          const part = expected.subarray(offset, offset + width);
          borrowed.fill(255);
          borrowed.set(part, 3);
          yield borrowed.subarray(0, 0);
          yield borrowed.subarray(3, 3 + part.length);
        }
      } finally { borrowed.fill(0); }
    }
    const result = await collect(fragments(), new AbortController().signal, expected.length);
    assert.deepEqual(result, expected, String(width));
    assert.equal(result.byteOffset, 0);
    assert.equal(result.buffer.byteLength, expected.length);
  }
});

test("collect copies a single payload only once, ignoring empty reads", async t => {
  const borrowed = Uint8Array.of(255, 1, 2, 3, 255);
  const view = borrowed.subarray(1, 4);
  const empty = borrowed.subarray(0, 0);
  let allocations = 0;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      allocations++;
      return Reflect.construct(target, args);
    },
  }));
  async function* chunks(): ByteSource {
    yield empty;
    yield view;
    borrowed.fill(0);
    yield empty;
  }
  const result = await collect(chunks(), new AbortController().signal, 3);
  assert.deepEqual([...result], [1, 2, 3]);
  assert.equal(result.byteOffset, 0);
  assert.equal(result.buffer.byteLength, 3);
  assert.equal(allocations, 1);
});
