import assert from "node:assert/strict";
import { test } from "node:test";
import type { ByteSource, CommandContext } from "safe-bash-contracts";
import { Budget, lineRecordBatches, type LineRecordBatch } from "./commands/text-programs/shared.js";

function ledger(rejectAt = Infinity) {
  let live = 0, peak = 0;
  const requests: number[] = [];
  const failure = new Error("memory denied");
  return {
    failure, requests,
    get live() { return live; },
    get peak() { return peak; },
    reserve(bytes: number) {
      requests.push(bytes);
      if (requests.length === rejectAt) throw failure;
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    },
  };
}

function batches(chunks: ByteSource | readonly Uint8Array[], memoryBudget = ledger(), maxBufferBytes = Infinity, signal = new AbortController().signal) {
  const stdin: ByteSource = (async function* () { yield* chunks; })();
  const context = { stdin, signal, memoryBudget } as unknown as CommandContext;
  return lineRecordBatches(context, [], new Budget(context, { maxBufferBytes }));
}

function lines(batch: LineRecordBatch): string[] {
  const result: string[] = [];
  let start = 0;
  for (let i = 0; i < batch.ends.length; i++) {
    const end = batch.ends[i]!;
    result.push((i === 0 ? batch.firstLinePrefix : "") + batch.text.slice(start, end) + "\n");
    start = end + 1;
  }
  if (batch.trailingText !== undefined) result.push(batch.trailingText);
  return result;
}

for (const length of [256, 512]) test(`rejects a ${length}-byte oversized line before allocating or decoding`, async t => {
  const chunk = new Uint8Array(length).fill(120);
  const memory = ledger(1);
  const source = batches([chunk], memory, 8);
  const arrays = t.mock.method(globalThis, "Int32Array", new Proxy(Int32Array, {
    construct() { assert.fail("index allocation before line admission"); },
  }));
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct() { assert.fail("raw allocation before admission"); },
  }));
  t.mock.method(chunk, "slice", () => { assert.fail("raw copy before line admission"); });
  t.mock.method(String, "fromCharCode", () => { assert.fail("decode before line admission"); });
  await assert.rejects(source.next(), { message: "text buffer limit exceeded" });
  assert.equal(arrays.mock.callCount(), 0);
  assert.deepEqual(memory.requests, []);
});

test("a rejecting ledger denies newline-only input before indexes, copies or decoding", async t => {
  const chunk = new Uint8Array(256).fill(10);
  const memory = ledger(1);
  const source = batches([chunk], memory, 8);
  const arrays = t.mock.method(globalThis, "Int32Array", new Proxy(Int32Array, {
    construct() { assert.fail("index allocation before memory admission"); },
  }));
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct() { assert.fail("raw allocation before admission"); },
  }));
  t.mock.method(chunk, "slice", () => { assert.fail("copy before memory admission"); });
  t.mock.method(String, "fromCharCode", () => { assert.fail("decode before memory admission"); });
  await assert.rejects(source.next(), error => error === memory.failure);
  assert.equal(arrays.mock.callCount(), 0);
  assert.equal(memory.live, 0);
});

for (const count of [256, 8193]) test(`admits exact indexes and decoded storage for ${count} empty lines`, async t => {
  const chunk = new Uint8Array(count).fill(10);
  const memory = ledger();
  const allocated: number[] = [];
  const NativeInt32Array = Int32Array;
  t.mock.method(globalThis, "Int32Array", new Proxy(NativeInt32Array, {
    construct(target, args: [number]) {
      const size = args[0] * NativeInt32Array.BYTES_PER_ELEMENT;
      assert.ok(memory.live >= size + 2 * count);
      allocated.push(size);
      return new target(...args);
    },
  }));
  const source = batches([chunk], memory, 8);
  const first = await source.next();
  assert.equal(first.done, false);
  assert.deepEqual(lines(first.value!), Array<string>(count).fill("\n"));
  assert.deepEqual(allocated, [4 * count], "no speculative capacity or index-table growth");
  assert.ok(memory.live >= 6 * count);
  assert.ok(memory.peak <= 8 * count + 8 * Math.min(4096, count));
  assert.equal((await source.next()).done, true);
  assert.equal(memory.live, 0);
});

test("keeps only the tail between batches and owns prefixes until their yield is consumed", async () => {
  const memory = ledger();
  const chunk = new Uint8Array(10002).fill(10);
  chunk.set([97, 98], 10000);
  const source = batches((async function* () {
    yield chunk;
    assert.equal(memory.live, 4, "the two-byte tail must not retain the large batch");
    chunk.fill(255);
    yield Uint8Array.of(99, 10, 100);
    assert.equal(memory.live, 2);
    yield Uint8Array.of(101);
  })(), memory);
  const first = (await source.next()).value!;
  assert.equal(first.ends.length, 10000);
  const second = (await source.next()).value!;
  assert.deepEqual(lines(second), ["abc\n"]);
  assert.ok(memory.live >= 4 + 4 + 4 + 2, "prefix, text, index and next tail overlap");
  assert.equal(first.text, "\n".repeat(10000), "input reuse must not change yielded text");
  assert.equal(first.ends[9999], 9999, "later batches must not reuse yielded indexes");
  const tail = (await source.next()).value!;
  assert.deepEqual(lines(tail), ["de"]);
  assert.ok(memory.live >= 4);
  assert.equal((await source.next()).done, true);
  assert.equal(memory.live, 0);
});

for (const ending of ["return", "throw", "input failure", "abort", "complete"] as const) {
  test(`releases batch and tail ownership on ${ending}`, async () => {
    const memory = ledger();
    const controller = new AbortController();
    const failure = new Error(ending);
    let closed = false;
    const source = batches((async function* () {
      try {
        yield Uint8Array.of(97, 10, 98);
        if (ending === "input failure") throw failure;
        yield Uint8Array.of(99);
      } finally { closed = true; }
    })(), memory, Infinity, controller.signal);
    await source.next();
    assert.ok(memory.live > 0);
    if (ending === "return") await source.return(undefined);
    else if (ending === "throw") await assert.rejects(source.throw(failure), error => error === failure);
    else if (ending === "input failure") await assert.rejects(source.next(), error => error === failure);
    else if (ending === "abort") {
      controller.abort(failure);
      await assert.rejects(source.next(), error => error === failure);
    } else {
      assert.deepEqual(lines((await source.next()).value!), ["bc"]);
      assert.ok(memory.live > 0);
      await source.next();
    }
    assert.equal(memory.live, 0);
    assert.equal(closed, true);
  });
}

for (const rejectAt of [1, 2, 3, 4, 5, 6]) test(`releases prior ownership when reservation ${rejectAt} fails`, async () => {
  const memory = ledger(rejectAt);
  const source = batches([Uint8Array.of(97), Uint8Array.of(98, 10, 99), Uint8Array.of(100)], memory);
  await assert.rejects(async () => { for await (const batch of source) assert.ok(batch); }, error => error === memory.failure);
  assert.equal(memory.live, 0);
});

test("checks split prefixes and final tails before decoding the next input", async t => {
  for (const suffix of [Uint8Array.of(10), new Uint8Array()]) {
    const memory = ledger();
    const source = batches((async function* () {
      yield new Uint8Array(8).fill(97);
      t.mock.method(String, "fromCharCode", () => { assert.fail("oversized continuation decoded"); });
      yield Uint8Array.of(98, ...suffix);
    })(), memory, 8);
    await assert.rejects(source.next(), { message: "text buffer limit exceeded" });
    assert.equal(memory.live, 0);
    t.mock.restoreAll();
  }
});

test("preserves byte values, split UTF-8, CR, NUL, empty chunks and unterminated EOF", async () => {
  const chunks = [new Uint8Array(), Uint8Array.of(0xc3), Uint8Array.of(0xa9, 0, 13, 10), Uint8Array.of(0x80, 0xff, 10, 0xe2), new Uint8Array(), Uint8Array.of(0x82)];
  const memory = ledger();
  const result: string[] = [];
  for await (const batch of batches(chunks, memory)) result.push(...lines(batch));
  assert.deepEqual(result, ["\xc3\xa9\0\r\n", "\x80\xff\n", "\xe2\x82"]);
  assert.equal(memory.live, 0);
});

for (const action of ["return", "abort"] as const) test(`releases the final EOF tail on ${action}`, async () => {
  const memory = ledger();
  const controller = new AbortController();
  const source = batches([Uint8Array.of(97)], memory, Infinity, controller.signal);
  assert.deepEqual(lines((await source.next()).value!), ["a"]);
  assert.equal(memory.live, 2);
  if (action === "return") await source.return(undefined);
  else {
    controller.abort(new Error("cancelled at EOF"));
    await assert.rejects(source.next(), error => error === controller.signal.reason);
  }
  assert.equal(memory.live, 0);
});

test("releases reservations if decoding throws", async t => {
  const memory = ledger();
  const failure = new Error("decode failed");
  const source = batches([Uint8Array.of(97, 10, 98)], memory);
  t.mock.method(String, "fromCharCode", () => {
    assert.ok(memory.live > 0);
    throw failure;
  });
  await assert.rejects(source.next(), error => error === failure);
  assert.equal(memory.live, 0);
});

test("keeps Infinity defaults and file boundaries without a memory ledger", async () => {
  const stdin = { async *[Symbol.asyncIterator]() { yield new Uint8Array(512).fill(120); } };
  const context = { stdin, signal: new AbortController().signal } as unknown as CommandContext;
  const result: { lines: string[]; file: string; index: number }[] = [];
  for await (const batch of lineRecordBatches(context, ["-", "/dev/stdin"], new Budget(context, {}))) {
    result.push({ lines: lines(batch), file: batch.file, index: batch.fileIndex });
  }
  assert.deepEqual(result, [
    { lines: ["x".repeat(512)], file: "-", index: 0 },
    { lines: ["x".repeat(512)], file: "/dev/stdin", index: 1 },
  ]);
});
