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
