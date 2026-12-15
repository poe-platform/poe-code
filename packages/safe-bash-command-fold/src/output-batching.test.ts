import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { FsError } from 'safe-bash-contracts/errors';
import { fold } from './command.js';
import { foldLineBytes } from './contracts.js';
import { createFoldEngine } from './engine.js';

const encoder = new TextEncoder();
const line = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\n';
const wrapped = 'abcdefghijklmnopqrst\nuvwxyzABCDEFGHIJKLMN\nOPQRSTUVWXYZ\n';

function fixture(input = encoder.encode(line.repeat(10000))) {
  const chunks: Uint8Array[] = [], cleanups: (() => void | Promise<void>)[] = [];
  let pulls = 0, returns = 0, firstWritePull = 0;
  const controller = new AbortController();
  const context: CommandContext = {
    command: 'fold', ...createCommandArguments([]), cwd: '/', env: {},
    fs: {} as CommandContext['fs'], signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        for (let offset = 0; offset < input.length; offset += 65536) {
          pulls++;
          yield input.subarray(offset, offset + 65536);
        }
        pulls++;
      } finally { returns++; }
    } },
    stdout: { async write(bytes) { firstWritePull ||= pulls; chunks.push(bytes.slice()); } },
    stderr: { async write() { assert.fail('Unexpected diagnostic'); } },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  return { context, chunks, cleanups, controller, output: () => Buffer.concat(chunks),
    counts: () => ({ pulls, returns, firstWritePull }) };
}

test('batches processing quanta, sends the first output promptly, and flushes before every input pull', async () => {
  const f = fixture();
  const source = f.context.stdin;
  const context = { ...f.context, stdin: { async *[Symbol.asyncIterator]() {
    let previousBytes = 0;
    const expected = Buffer.from(wrapped.repeat(10000));
    for await (const bytes of source) {
      if (previousBytes) {
        // Only the unterminated line may remain in the engine between reads.
        const completeLines = Math.floor(previousBytes / line.length);
        const remaining = previousBytes % line.length;
        const emitted = completeLines * wrapped.length + Math.max(0, Math.floor((remaining - 1) / 20)) * 21;
        assert.deepEqual(f.output(), expected.subarray(0, emitted));
      }
      yield bytes;
      previousBytes += bytes.length;
    }
  } } };
  const result = await fold(context, { width: 20, limits: { outputBytes: wrapped.length * 10000 } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(f.output(), Buffer.from(wrapped.repeat(10000)));
  assert.ok(f.chunks.length <= 18, `Expected bounded batches, got ${f.chunks.length} writes`);
  assert.ok(f.chunks.every(chunk => chunk.length <= 65536));
  assert.deepEqual(f.counts(), { pulls: 10, returns: 1, firstWritePull: 1 });
  assert.equal(result.accounting.outputBytes, f.output().length);
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
});

test('flushes the admitted prefix before a producer failure', async () => {
  const f = fixture();
  const failure = new Error('input failed');
  const source = f.context.stdin;
  const context = { ...f.context, stdin: { async *[Symbol.asyncIterator]() {
    for await (const bytes of source) { yield bytes; throw failure; }
  } } };
  await assert.rejects(fold(context, { width: 20 }), error => error === failure);
  const expected = Buffer.from(wrapped.repeat(10000));
  assert.deepEqual(f.output(), expected.subarray(0, 68001));
  assert.equal(f.counts().returns, 1);
});

for (const stop of ['cancel-first', 'broken-pipe-first', 'partial-batch'] as const) {
  test(`${stop} stops input and closes it once without retrying output`, async () => {
    const f = fixture();
    const failure = stop === 'cancel-first' ? new Error('cancelled') : new FsError('EPIPE');
    let writes = 0;
    const context = { ...f.context, stdout: { async write(bytes: Uint8Array) {
      writes++;
      if (stop === 'partial-batch' && writes === 1) { f.chunks.push(bytes.slice()); return; }
      f.chunks.push(bytes.slice(0, stop === 'partial-batch' ? 7 : bytes.length));
      if (stop === 'cancel-first') f.controller.abort(failure);
      else throw failure;
    } } };
    await assert.rejects(fold(context, { width: 20 }), error => error === failure);
    assert.equal(writes, stop === 'partial-batch' ? 2 : 1);
    assert.equal(f.output().length, stop === 'partial-batch' ? 4242 : 4235);
    assert.equal(f.counts().pulls, 1);
    assert.equal(f.counts().returns, 1);
    assert.deepEqual(f.output(), Buffer.from(wrapped.repeat(10000)).subarray(0, f.output().length));
    await Promise.all(f.cleanups.map(cleanup => cleanup()));
  });
}

for (const spare of [8600, 18000, 145000]) test(`retained budget ${spare} preserves bytes using admitted batches`, async () => {
  const f = fixture(encoder.encode(line.repeat(300)));
  const retainedBytes = foldLineBytes + 4 + 9 + spare;
  const result = await fold(f.context, { width: 20, limits: { retainedBytes } });
  assert.deepEqual(f.output(), Buffer.from(wrapped.repeat(300)));
  assert.ok(result.accounting.peakRetainedBytes <= retainedBytes);
});

for (const limits of [{ inputBytes: 10000 }, { outputBytes: 9000 }, { work: 70000 }]) {
  test(`budget failure flushes already admitted output: ${JSON.stringify(limits)}`, async () => {
    const f = fixture();
    await assert.rejects(fold(f.context, { width: 20, limits }), /limit exceeded/i);
    assert.deepEqual(f.output(), Buffer.from(wrapped.repeat(10000)).subarray(0, 8491));
    assert.equal(f.counts().pulls, 1);
    assert.equal(f.counts().returns, 1);
  });
}

test('registered cleanup stops a batched write and drains the input', async () => {
  const f = fixture();
  let cleanup: Promise<void> | void;
  let writes = 0;
  const context = { ...f.context, stdout: { async write() {
    if (++writes === 2) cleanup = f.cleanups[0]!();
  } } };
  await assert.rejects(fold(context, { width: 20 }), /closed/i);
  await cleanup!;
  assert.equal(writes, 2);
  assert.equal(f.counts().pulls, 1);
  assert.equal(f.counts().returns, 1);
});

test('single-fragment output needs no extra copy when the work budget is exhausted', async () => {
  const input = encoder.encode('a'.repeat(4097));
  const engine = createFoldEngine({ width: 4095, mode: 'columns', spaces: false, files: [] }, 'C');
  engine.push(input.subarray(0, 4096)); engine.push(input.subarray(4096)); engine.endFile();
  // SDK argument admission plus the one input chunk and EOF pull.
  const work = engine.accounting().work + 12 + 2;
  engine.dispose();
  const f = fixture(input);
  const result = await fold(f.context, { width: 4095, locale: 'C', limits: { work } });
  assert.equal(f.output().toString(), 'a'.repeat(4095) + '\n' + 'aa');
  assert.equal(result.accounting.work, work);
});
