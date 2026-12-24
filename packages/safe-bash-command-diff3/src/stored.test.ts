import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { defaultStorageCacheBytes, IntegerTable } from '@poe-code/safe-fs/storage';
import type { CommandContext } from 'safe-bash-contracts/command';
import { diff3DefaultLimits } from './behavior.js';
import { alignStoredPair } from './stored-alignment.js';
import { compareStoredDiff3 } from './stored-behavior.js';
import { StoredWork } from './stored.js';

function context(): CommandContext {
  return { command: 'diff3', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} } };
}

test('identical documents compare bounded blocks without allocating alignment storage', async t => {
  const work = new StoredWork(context(), diff3DefaultLimits);
  const bytes = new TextEncoder().encode('a\n'.repeat(8193));
  try {
    const inputs = await Promise.all(Array.from({ length: 3 }, () => work.load({ async *[Symbol.asyncIterator]() { yield bytes; } })));
    const allocations = t.mock.method(work.storage, 'allocate');
    const reads = inputs.map(input => t.mock.method(input.data, 'read'));
    const comparisons = inputs.map(input => t.mock.method(input, 'equal'));
    const before = work.work;
    const result = await compareStoredDiff3(inputs, { files: ['a', 'b', 'c'] }, work);
    assert.equal(result.exitCode, 0);
    assert.equal(result.outputBytes, 0);
    assert.equal(allocations.mock.callCount(), 0);
    assert.equal(work.peakGraphCells, 0);
    assert.equal(work.work - before, 2 * bytes.length);
    assert.ok(comparisons.every(compare => compare.mock.callCount() === 0));
    assert.equal(reads.reduce((count, read) => count + read.mock.callCount(), 0), 8);
    for (const read of reads) for (const call of read.mock.calls) assert.ok(call.arguments[1] <= 16384);
  } finally { await work.close(); }
});

test('identical comparison checkpoints before reading the next block and releases its stores', async t => {
  const controller = new AbortController(), ctx = { ...context(), signal: controller.signal };
  const work = new StoredWork(ctx, diff3DefaultLimits);
  const bytes = new Uint8Array(defaultStorageCacheBytes).fill(97);
  const opened = t.mock.fn(ctx.fs.createAnonymous!);
  ctx.fs.createAnonymous = opened;
  const released = t.mock.method(ctx.fs, 'release');
  try {
    const inputs = await Promise.all(Array.from({ length: 3 }, () => work.load({ async *[Symbol.asyncIterator]() { yield bytes; } })));
    const first = inputs[0]!;
    const read = first.data.read.bind(first.data);
    const reads = t.mock.method(first.data, 'read', async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      controller.abort(false);
      return bytes;
    });
    await assert.rejects(compareStoredDiff3(inputs, { files: ['a', 'b', 'c'] }, work), reason => reason === false || (reason instanceof Error && 'code' in reason && reason.code === 'CANCELLED'));
    assert.equal(reads.mock.callCount(), 1);
  } finally { await work.close(); }
  assert.ok(opened.mock.callCount() > 0);
  assert.equal(released.mock.callCount(), opened.mock.callCount());
});

for (const limits of [{ work: 100000 }, { graphCells: 100000 }]) test(`identical comparison preserves explicit ${Object.keys(limits)[0]} accounting`, async () => {
  const work = new StoredWork(context(), { ...diff3DefaultLimits, ...limits });
  try {
    const document = await work.load({ async *[Symbol.asyncIterator]() { yield new TextEncoder().encode('same\n'); } });
    const result = await compareStoredDiff3([document, document, document], { files: ['a', 'b', 'c'] }, work);
    assert.equal(result.exitCode, 0);
    assert.ok(work.peakGraphCells > 0);
  } finally { await work.close(); }
});

for (const kind of ['alignment', 'output'] as const) test(`${kind} storage inherits the shared byte budget`, async t => {
  const ctx = context(), work = new StoredWork(ctx, diff3DefaultLimits);
  const opened = t.mock.fn(ctx.fs.createAnonymous!);
  ctx.fs.createAnonymous = opened;
  const readers = t.mock.method(ctx.fs, 'open');
  const released = t.mock.method(ctx.fs, 'release');
  const output = kind === 'output' ? work.output() : undefined;
  const store = output ?? work.storage;
  try {
    await store.append(new Uint8Array(defaultStorageCacheBytes - 8).fill(37));
    assert.equal(opened.mock.callCount(), 0);
    await store.append(new Uint8Array([42]));
    assert.equal(opened.mock.callCount(), 1);
    if (!output) {
      assert.deepEqual(await work.storage.read(8, 1), new Uint8Array([37]));
      assert.deepEqual(await work.storage.read(defaultStorageCacheBytes, 1), new Uint8Array([42]));
    } else {
      let length = 0;
      for await (const bytes of output.bytes()) {
        const expected = new Uint8Array(bytes.length).fill(37);
        length += bytes.length;
        if (length === defaultStorageCacheBytes - 7) expected[expected.length - 1] = 42;
        assert.deepEqual(bytes, expected);
      }
      assert.equal(length, defaultStorageCacheBytes - 7);
    }
  } finally { await work.close(); }
  assert.equal(released.mock.callCount(), opened.mock.callCount() + readers.mock.callCount());
});

test('alignment retains equivalences as long as the shared integer table', async t => {
  const work = new StoredWork(context(), { ...diff3DefaultLimits, work: 1000000 });
  const source = { async *[Symbol.asyncIterator]() {
    yield new TextEncoder().encode(Array.from({ length: 300 }, (_, i) => `line ${i}\n`).join(''));
  } };
  try {
    const document = await work.load(source);
    const allocations = t.mock.method(work.storage, 'allocate');
    const table = new IntegerTable(work.storage);
    for (let i = 0; i < document.length; i++) await table.set(BigInt(i), BigInt(i));
    const sharedNodes = allocations.mock.calls.filter(call => call.arguments[0] === 128).length;
    allocations.mock.resetCalls();
    assert.equal((await alignStoredPair(document, document, {}, work)).length, 0);
    assert.equal(allocations.mock.calls.filter(call => call.arguments[0] === 128).length, sharedNodes);
  } finally { await work.close(); }
});

test('retention covers all nine inherited stores and rejects an insufficient explicit quota', async () => {
  const reserve = 9 * defaultStorageCacheBytes + 1024 * 1024;
  const retained: number[] = [];
  const work = new StoredWork(context(), { ...diff3DefaultLimits, retainedBytes: reserve }, undefined, bytes => retained.push(bytes));
  try {
    work.reserve(); work.reserve();
    assert.deepEqual(retained, [reserve]);
    assert.equal(work.peakRetainedBytes, reserve);
  } finally { await work.close(); }
  assert.equal(work.retainedBytes, 0);
  const limited = new StoredWork(context(), { ...diff3DefaultLimits, retainedBytes: reserve - 1 });
  try {
    assert.throws(() => limited.reserve(), { code: 'LIMIT', resource: 'retainedBytes' });
    assert.equal(limited.peakRetainedBytes, 0);
  } finally { await limited.close(); }
});

for (const kind of ['alignment', 'output'] as const) for (const failure of ['write', 'cancel'] as const) {
  test(`${kind} storage releases its spill handle after ${failure}`, async t => {
    const controller = new AbortController(), ctx = { ...context(), signal: controller.signal };
    const work = new StoredWork(ctx, diff3DefaultLimits);
    const reason = new Error('spill interrupted');
    const opened = t.mock.fn(ctx.fs.createAnonymous!);
    ctx.fs.createAnonymous = opened;
    const released = t.mock.method(ctx.fs, 'release');
    const forgotten = t.mock.method(ctx.fs, 'forget');
    const write = ctx.fs.write!;
    ctx.fs.write = async (...args: Parameters<typeof write>) => {
      if (failure === 'write') throw reason;
      controller.abort(reason);
      return write.apply(ctx.fs, args);
    };
    const store = kind === 'alignment' ? work.storage : work.output();
    try {
      await assert.rejects(store.append(new Uint8Array(defaultStorageCacheBytes)), error => error === reason);
    } finally { await work.close(); await work.close(); }
    assert.equal(opened.mock.callCount(), 1);
    const descriptor = await opened.mock.calls[0]!.result;
    assert.ok(descriptor);
    assert.equal(released.mock.callCount(), 1);
    assert.deepEqual(released.mock.calls[0]!.arguments, [descriptor.ino, descriptor.fh]);
    assert.ok(forgotten.mock.calls.some(call => call.arguments[0] === descriptor.ino && call.arguments[1] === 1));
  });
}

test('input documents inherit the storage byte budget', async t => {
  const ctx = context(), work = new StoredWork(ctx, diff3DefaultLimits);
  const opened = t.mock.fn(ctx.fs.createAnonymous!);
  ctx.fs.createAnonymous = opened;
  try {
    const document = await work.load({ async *[Symbol.asyncIterator]() {
      yield new Uint8Array(defaultStorageCacheBytes - 8).fill(120);
    } });
    assert.equal(opened.mock.callCount(), 0);
    assert.equal(document.size, defaultStorageCacheBytes - 8);
    assert.deepEqual(await document.data.read(8, 1), new Uint8Array([120]));
  } finally { await work.close(); }
});
