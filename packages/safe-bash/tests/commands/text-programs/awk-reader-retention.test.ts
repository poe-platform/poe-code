import assert from "node:assert/strict";
import test from "node:test";
import type { ByteSource, CommandContext } from "../../../src/contracts/index.js";
import { Reader } from "../../../src/commands/text-programs/awk-reader.js";
import { AwkRetention } from "../../../src/commands/text-programs/awk-retention.js";
import { Budget, getCachedLatin1Batch } from "../../../src/commands/text-programs/shared.js";

const originalSet = Uint8Array.prototype.set;

function budget(maxBufferBytes = 64, signal = new AbortController().signal): Budget {
  return new Budget({ signal } as CommandContext, { maxBufferBytes });
}

function source(chunks: Uint8Array[], close?: () => Promise<void>) {
  let pulls = 0, returns = 0, acquisitions = 0;
  const stream: ByteSource = { [Symbol.asyncIterator]() {
    acquisitions++;
    return {
      async next() { const chunk = chunks[pulls++]; return chunk === undefined ? { done: true, value: undefined } : { done: false, value: chunk }; },
      async return() { returns++; await close?.(); return { done: true, value: undefined }; },
    };
  } };
  return { stream, pulls: () => pulls, returns: () => returns, acquisitions: () => acquisitions };
}

test("awk readers share retained capacity and admit before copying rejected bytes", async context => {
  const retention = new AwkRetention(8);
  const first = new Reader(source([Buffer.from("a\nxxxx")]).stream, budget(), retention);
  const rejected = Buffer.from("b\nzz");
  const secondSource = source([rejected]);
  const second = new Reader(secondSource.stream, budget(), retention);
  context.after(async () => { await first.close(); await second.close(); });
  assert.equal(await first.read("\n"), "a");
  assert.equal(retention.retainedBytes, 6, "consumed prefixes keep their block capacity charged");
  let copied = false;
  const set = Uint8Array.prototype.set;
  context.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, bytes: ArrayLike<number>, offset?: number) {
    if (bytes === rejected) copied = true;
    return set.call(this, bytes, offset);
  });
  await assert.rejects(second.read("\n"), /retained text limit/u);
  assert.equal(copied, false);
  assert.equal(secondSource.pulls(), 1);
  new Uint8Array(rejected.length).set(rejected);
  assert.equal(copied, true, "the copy observer must recognize its source");
  await first.close();
  assert.equal(retention.retainedBytes, 0);
});

test("awk reader copy observer restores the original method", () => {
  assert.equal(Uint8Array.prototype.set, originalSet);
});

test("awk reader releases exact-capacity blocks at consumption and retains EOF cursors", async () => {
  const retention = new AwkRetention(4), input = source([Buffer.from("a\nb\n")]);
  const reader = new Reader(input.stream, budget(4), retention);
  assert.equal(await reader.read("\n"), "a"); assert.equal(retention.retainedBytes, 4);
  assert.equal(await reader.read("\n"), "b"); assert.equal(retention.retainedBytes, 0);
  assert.equal(await reader.read("\n"), undefined);
  assert.equal(await reader.read("\n"), undefined);
  assert.equal(input.pulls(), 2);
  await reader.close();
});

test("awk reader preserves arbitrary separator changes, paragraph boundaries and raw bytes", async () => {
  const retention = new AwkRetention(64);
  const reader = new Reader(source([Buffer.from("\n\na\nb:c\n"), Buffer.from("\n\nd\n"), Uint8Array.of(255, 0)]).stream, budget(), retention);
  assert.equal(await reader.read(""), "a\nb:c");
  assert.equal(await reader.read("\n"), "d");
  assert.equal(await reader.read(":"), "\xff\x00");
  assert.equal(await reader.read(""), undefined);
  assert.equal(retention.retainedBytes, 0);
  await reader.close();
});

test("awk reader releases capacity and closes exactly once even for falsey return failures", async () => {
  for (const reason of [false, null, 0, ""]) {
    const retention = new AwkRetention(8), input = source([Buffer.from("a\ntail")], async () => { throw reason; });
    const reader = new Reader(input.stream, budget(), retention);
    assert.equal(await reader.read("\n"), "a");
    await assert.rejects(reader.close(), error => Object.is(error, reason));
    await assert.rejects(reader.close(), error => Object.is(error, reason));
    assert.equal(retention.retainedBytes, 0);
    assert.equal(input.returns(), 1);
    assert.equal(await reader.read("\n"), undefined);
  }
});

for (const separator of ["\n", ""]) test(`awk reader concurrent close prevents late input publication: ${JSON.stringify(separator)}`, async () => {
  let deliver!: (value: IteratorResult<Uint8Array>) => void;
  const pending = new Promise<IteratorResult<Uint8Array>>(resolve => { deliver = resolve; });
  let returns = 0;
  const input: ByteSource = { [Symbol.asyncIterator]() { return { next: () => pending, async return() { returns++; return { done: true, value: undefined }; } }; } };
  const retention = new AwkRetention(8), reader = new Reader(input, budget(), retention);
  const reading = reader.read(separator);
  const closing = reader.close(), again = reader.close();
  deliver({ done: false, value: Buffer.from("a\ntail") });
  assert.equal(await reading, undefined);
  await Promise.all([closing, again]);
  assert.equal(retention.retainedBytes, 0); assert.equal(returns, 1);
});

for (const close of ["close", "closeSyncOrAsync"] as const) test(`closed awk reader fast paths remain empty after ${close}`, async () => {
  const retention = new AwkRetention(8), input = source([Buffer.from("a\ntail")]);
  const reader = new Reader(input.stream, budget(), retention);
  assert.equal(await reader.read("\n"), "a");
  await reader[close]();
  assert.equal(reader.readSync("\n"), undefined);
  const output = { source: "untouched", start: 1, end: 2 };
  assert.equal(reader.readSliceSync("\n", output), false);
  assert.deepEqual(output, { source: "untouched", start: 1, end: 2 });
  assert.equal(retention.retainedBytes, 0);
  assert.equal(input.pulls(), 1);
  assert.equal(input.returns(), 1);
});

for (const close of ["close", "closeSyncOrAsync"] as const) test(`awk readers stay isolated while a read is suspended after ${close}`, async () => {
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const firstBudget = budget(8192);
  let checkpoint = false;
  const beforeRead = () => { checkpoint = true; return pending; };
  const firstRetention = new AwkRetention(8192), nextRetention = new AwkRetention(8192);
  const first = new Reader(source([Buffer.from("a".repeat(4096) + "\n")]).stream, firstBudget, firstRetention, beforeRead);
  const reading = first.read("\n");
  let next: Reader | undefined;
  try {
    assert.equal(checkpoint, true);
    await first[close]();
    next = new Reader(source([Buffer.from("b".repeat(4096) + "\n")]).stream, budget(8192), nextRetention);
    resume();
    assert.equal(await reading, undefined);
    assert.equal(firstRetention.retainedBytes, 0);
    assert.equal(nextRetention.retainedBytes, 0);
    assert.equal(await next.read("\n"), "b".repeat(4096));
  } finally {
    resume();
    await reading;
    await first.close();
    await next?.close();
  }
});

for (const sync of [false, true]) for (const buffer of [false, true]) test(`awk reader copies borrowed views before producer reuse: sync=${sync}, buffer=${buffer}`, async () => {
  const retention = new AwkRetention(16), backing = buffer ? Buffer.from([255, 195]) : Uint8Array.of(255, 195);
  let pulls = 0;
  const producer = (function* () { pulls++; yield backing; backing.set([169, 0]); pulls++; yield backing; backing.fill(120); })();
  const input: ByteSource = { [Symbol.asyncIterator]() { return {
    next: async () => producer.next(),
    ...(sync ? { tryNextSync: () => producer.next() } : {}),
  }; } };
  const reader = new Reader(input, budget(), retention);
  const slice = { source: "", start: 0, end: 0 };
  assert.equal(reader.readSliceSync("\n", slice), false);
  assert.equal(await reader.read("\n"), "\xff\xc3\xa9\0");
  assert.equal(pulls, 2); assert.equal(retention.retainedBytes, 0);
  await reader.close();
});

test("Latin1 batches refresh content and record boundaries after interior producer reuse", () => {
  const chunk = Buffer.alloc(256, 120);
  chunk[63] = chunk[255] = 10;
  const first = getCachedLatin1Batch(chunk)!;
  const unchanged = getCachedLatin1Batch(chunk)!;
  assert.notEqual(unchanged, first);
  assert.deepEqual(unchanged, first);
  chunk[1] = 255;
  chunk[63] = 120;
  chunk[64] = 10;
  const second = getCachedLatin1Batch(chunk)!;
  assert.equal(second.text, chunk.toString("latin1"));
  assert.deepEqual([...second.ends], [64, 255]);
  assert.equal(second.maxLineLen, 190);
  assert.deepEqual([...first.ends], [63, 255]);
  assert.equal(first.text.charCodeAt(1), 120);
});

test("awk reader keeps per-reader admission independent of aggregate room", async context => {
  const retention = new AwkRetention(64), rejected = Buffer.from("de");
  const input = source([Buffer.from("abc"), rejected, Buffer.from("\n")]);
  const reader = new Reader(input.stream, budget(4), retention);
  context.after(() => reader.close());
  let copied = false;
  context.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, bytes: ArrayLike<number>, offset?: number) {
    if (bytes === rejected) copied = true;
    return originalSet.call(this, bytes, offset);
  });
  await assert.rejects(reader.read("\n"), /text buffer limit/u);
  assert.equal(copied, false); assert.equal(input.pulls(), 2); assert.equal(retention.retainedBytes, 3);
  await reader.close(); assert.equal(retention.retainedBytes, 0);
});

test("awk reader ignores empty chunks and does not acquire input when closed unused", async () => {
  const retention = new AwkRetention(0), input = source([new Uint8Array(), new Uint8Array()]);
  const reader = new Reader(input.stream, budget(), retention);
  assert.equal(await reader.read("\n"), undefined);
  assert.equal(retention.retainedBytes, 0); assert.equal(input.pulls(), 3);
  await reader.close();
  let acquired = false;
  const unused = new Reader({ [Symbol.asyncIterator]() { acquired = true; throw new Error("unused source acquired"); } }, budget(), retention);
  await unused.close(); assert.equal(await unused.read("\n"), undefined); assert.equal(acquired, false);
  assert.equal(unused.readSync("\n"), undefined);
  assert.equal(unused.readSliceSync("\n", { source: "", start: 0, end: 0 }), false);
});

test("awk reader close shares settlement while releasing storage before a pending return", async () => {
  let release!: () => void, entered!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const retention = new AwkRetention(8), input = source([Buffer.from("a\ntail")], async () => { entered(); await pending; });
  const reader = new Reader(input.stream, budget(), retention);
  await reader.read("\n");
  let settled = false;
  const closing = reader.close();
  const observed = closing.then(() => { settled = true; });
  assert.equal(reader.close(), closing);
  try {
    await started;
    assert.equal(settled, false); assert.equal(retention.retainedBytes, 0); assert.equal(input.returns(), 1);
    assert.equal(await reader.read("\n"), undefined);
  } finally { release(); }
  await observed;
});

for (const sync of [false, true]) test(`closed readers return EOF through both read routes: sync=${sync}`, async () => {
  const retention = new AwkRetention(8);
  const reader = new Reader(source([Buffer.from("a\ntail")]).stream, budget(), retention);
  await (sync ? reader.closeSyncOrAsync() : reader.close());
  const slice = { source: "unchanged", start: 1, end: 2 };
  assert.equal(reader.readSliceSync("\n", slice), false);
  assert.deepEqual(slice, { source: "unchanged", start: 1, end: 2 });
  assert.equal(await reader.read("\n"), undefined);
  assert.equal(retention.retainedBytes, 0);
});

test("synchronous input cannot publish bytes after closing its reader", () => {
  const retention = new AwkRetention(8);
  const input = {
    [Symbol.asyncIterator]() { return this; },
    async next() { return this.tryNextSync(); },
    tryNextSync(): IteratorResult<Uint8Array> {
      reader.closeSyncOrAsync();
      return { done: false, value: Buffer.from("late\n") };
    },
  };
  const reader = new Reader(input, budget(), retention);
  const slice = { source: "unchanged", start: 1, end: 2 };
  assert.equal(reader.readSliceSync("\n", slice), false);
  assert.deepEqual(slice, { source: "unchanged", start: 1, end: 2 });
  assert.equal(retention.retainedBytes, 0);
});

for (const reason of [false, null, 0, ""]) {
  test(`awk reader preserves falsey cancellation before acquisition and after a chunk: ${JSON.stringify(reason)}`, async () => {
    const caller = new AbortController(), retention = new AwkRetention(8, caller.signal);
    const input = source([Buffer.from("a\ntail")]);
    const reader = new Reader(input.stream, budget(64, caller.signal), retention);
    const preAbortedBudget = budget(64, caller.signal);
    assert.equal(await reader.read("\n"), "a");
    caller.abort(reason);
    await assert.rejects(reader.read("\n"), error => Object.is(error, reason));
    await reader.close();
    assert.equal(retention.retainedBytes, 0); assert.equal(input.pulls(), 1); assert.equal(input.returns(), 1);
    assert.throws(() => budget(64, caller.signal), error => Object.is(error, reason));
    const untouched = source([Buffer.from("x")]);
    const preAborted = new Reader(untouched.stream, preAbortedBudget, retention);
    await assert.rejects(preAborted.read("too long"), error => Object.is(error, reason));
    await preAborted.close();
    assert.equal(untouched.acquisitions(), 0); assert.equal(untouched.pulls(), 0); assert.equal(untouched.returns(), 0);
    assert.equal(retention.retainedBytes, 0);
  });
}

test("awk reader observes late rejected host reads after cancellation without publishing storage", async () => {
  let reject!: (reason: unknown) => void, entered!: () => void;
  const pending = new Promise<IteratorResult<Uint8Array>>((_resolve, fail) => { reject = fail; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const caller = new AbortController(), retention = new AwkRetention(8, caller.signal);
  let returns = 0;
  const input: ByteSource = { [Symbol.asyncIterator]() { return {
    next() { entered(); return pending; },
    async return() { returns++; return { done: true, value: undefined }; },
  }; } };
  const reader = new Reader(input, budget(64, caller.signal), retention);
  const reading = assert.rejects(reader.read("\n"), error => Object.is(error, false));
  await started;
  caller.abort(false);
  try {
    await reading; await reader.close();
    assert.equal(retention.retainedBytes, 0); assert.equal(returns, 1);
  } finally { reject(new Error("late host failure")); }
  await Promise.resolve();
});

test("awk reader preserves retained suffixes across many small block releases", async () => {
  const retention = new AwkRetention(1024);
  const data = `${"a".repeat(300)}\n${"b\n".repeat(300)}`;
  const reader = new Reader(source([...Buffer.from(data)].map(byte => Uint8Array.of(byte))).stream, budget(1024), retention);
  assert.equal(await reader.read("\n"), "a".repeat(300));
  for (let index = 0; index < 300; index++) assert.equal(await reader.read("\n"), "b");
  assert.equal(await reader.read("\n"), undefined); assert.equal(retention.retainedBytes, 0);
  await reader.close();
});

for (const failure of ["step", "buffer", "admission"] as const) test(`failed reader ${failure} preserves released reader isolation`, async context => {
  const seed = new Reader(source([Buffer.from("a")]).stream, budget(), new AwkRetention(64));
  await seed.close();
  const nextBudget = budget(failure === "buffer" ? 1 : 64);
  const retention = new AwkRetention(failure === "admission" ? 0 : 64);
  if (failure === "step") context.mock.method(nextBudget, "step", () => { throw new Error("step failed"); });
  const rejected = new Reader(source([Buffer.from("bb")]).stream, nextBudget, retention);
  await assert.rejects(rejected.read("\n"));
  await rejected.close();
  assert.ok((seed as unknown as { budget: unknown }).budget === undefined);
  assert.equal((seed as unknown as { retention: unknown }).retention, undefined);
  assert.equal(retention.retainedBytes, 0);
  const next = new Reader(source([Buffer.from("c")]).stream, budget(), new AwkRetention(64));
  assert.notEqual(next, seed);
  assert.equal(await next.read("\n"), "c");
  await next.close();
});

for (const sync of [false, true]) test(`closed reader cannot read a later reader's input: sync=${sync}`, async () => {
  const firstRetention = new AwkRetention(64);
  const first = new Reader(source([Buffer.from("first\n")]).stream, budget(), firstRetention);
  if (sync) await first.closeSyncOrAsync();
  else await first.close();
  const secondRetention = new AwkRetention(64);
  const second = new Reader(source([Buffer.from("second\n")]).stream, budget(), secondRetention);
  try {
    assert.equal(await first.read("\n"), undefined);
    assert.equal(await second.read("\n"), "second");
    assert.equal(firstRetention.retainedBytes, 0);
  } finally { await second.close(); }
  assert.equal(secondRetention.retainedBytes, 0);
});
