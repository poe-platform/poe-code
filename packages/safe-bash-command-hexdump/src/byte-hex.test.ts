import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { registerYieldCheckpoint } from 'safe-bash-contracts/yield';
import { filesystemOutputBudgets } from 'safe-bash-contracts/filesystem-output-budget';
import { run } from './test-helpers.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const input = Uint8Array.from({ length: 4096 }, (_, index) => index % 256);
const expected = Buffer.from(input).toString('hex');

for (const code of ['x', 'X']) test(`one-byte %02${code} streams bounded batches`, async () => {
  const chunks: Uint8Array[] = [];
  const result = await run(['-v', '-e', `1/1 "%02${code}"`], input, {}, {
    stdout: { async write(value) { chunks.push(value.slice()); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, '');
  assert.equal(Buffer.concat(chunks).toString(), code === 'x' ? expected : expected.toUpperCase());
  assert.equal(chunks[0]!.length, 2);
  assert.ok(chunks.length <= 3, `expected batches, got ${chunks.length} writes`);
  assert.ok(chunks.every(chunk => chunk.length <= 16384));
});

// Recorded from the general formatter before the byte-hex optimization.
for (const [limits, length, diagnostic] of [
  [{ maxOutputBytes: 5 }, 4, 'output bytes'],
  [{ maxWork: 200 }, 16, 'work'],
  [{ maxWork: 400 }, 60, 'work'],
  [{ maxBufferedBytes: 1300 }, 128, ''],
  [{ maxInputBytes: 63 }, 0, 'input bytes'],
] as const) test(`byte hex preserves finite allowances: ${JSON.stringify(limits)}`, async () => {
  const result = await run(['-v', '-e', '1/1 "%02x"'], input.subarray(0, 64), { limits });
  assert.equal(result.exitCode, diagnostic ? 1 : 0);
  assert.equal(Buffer.from(result.stdout, 'hex').toString(), expected.slice(0, length));
  assert.equal(Buffer.from(result.stderr, 'hex').toString(), diagnostic ? `hexdump: ${diagnostic} limit exceeded\n` : '');
});

for (const quota of [5, 6, 19]) test(`parent quota ${quota} preserves complete byte conversions`, async () => {
  const registerCleanup = () => {};
  const failure = new Error('parent quota');
  const chunks: Uint8Array[] = [];
  let written = 0;
  filesystemOutputBudgets.set(registerCleanup, {
    sinkBudget: sink => sink, remainingBytes: () => quota - written,
  });
  await assert.rejects(run(['-v', '-e', '1/1 "%02x"'], input, {}, {
    registerCleanup,
    stdout: { async write(value) {
      if (written + value.length > quota) throw failure;
      chunks.push(value.slice()); written += value.length;
    } },
  }), error => error === failure);
  assert.equal(Buffer.concat(chunks).toString(), expected.slice(0, quota - quota % 2));
});

for (const cancel of ['caller', 'consumer']) test(`byte hex drains a held batch on ${cancel} cancellation`, async () => {
  const caller = new AbortController(), consumer = new AbortController();
  const entered = deferred(), release = deferred();
  let pulls = 0, returns = 0, writes = 0, settled = false;
  const execution = run(['-v', '-e', '1/1 "%02x"'], undefined, {}, {
    signal: caller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try { pulls++; yield input; pulls++; yield input; } finally { returns++; }
    } },
    stdout: { async write() { assert.fail('owned sink required'); }, ownedOutput: {
      consumerClosed: consumer.signal,
      async write(value) {
        if (++writes === 2) { entered.resolve(); await release.promise; assert.ok(value.length > 2); }
      },
    } },
  });
  void execution.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    (cancel === 'caller' ? caller : consumer).abort(false);
    await setImmediate();
    assert.deepEqual({ pulls, returns, writes, settled }, { pulls: 1, returns: 0, writes: 2, settled: false });
    release.resolve();
    await assert.rejects(execution, error => error === false);
    assert.equal(returns, 1);
    assert.equal(writes, 2);
  } finally { release.resolve(); await execution.catch(() => {}); }
});

test('byte hex yields to cancellation before flushing buffered output', async () => {
  const caller = new AbortController();
  let writes = 0, returned = 0;
  registerYieldCheckpoint(caller.signal, () => { if (writes) caller.abort(false); });
  await assert.rejects(run(['-v', '-e', '1/1 "%02x"'], undefined, {}, {
    signal: caller.signal,
    stdin: { async *[Symbol.asyncIterator]() { try { yield input; } finally { returned++; } } },
    stdout: { async write(value) { assert.equal(value.length, 2); writes++; } },
  }), error => error === false);
  assert.equal(writes, 1);
  assert.equal(returned, 1);
});

test('byte hex preserves squeezing, skip/count, and chunk boundaries', async () => {
  const data = Uint8Array.of(0, 0, 0, 1, 2, 2, 255);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', data);
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, size, controls) => read(ino, fh, offset, Math.min(size, 1), controls);
  for (const [args, expected] of [
    [[], '00*\n0102*\nff'],
    [['-v', '-s', '2', '-n', '4'], '00010202'],
  ] as const) {
    const result = await run([...args, '-e', '1/1 "%02x"', ...(args.length ? ['/input'] : [])], undefined, {}, {
      fs,
      stdin: { async *[Symbol.asyncIterator]() { for (const byte of data) yield Uint8Array.of(byte); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    assert.equal(Buffer.from(result.stdout, 'hex').toString(), expected);
  }
});

for (const format of ['1/1 "[%02x]"', '1/1 "%#02x"', '1/1 "%02.0x"', '2/1 "%02x"', '1/2 "%02x"']) {
  test(`other custom formats retain their general rendering: ${format}`, async () => {
    const result = await run(['-v', '-e', format], Uint8Array.of(0, 17, 255));
    const general = await run(['-v', '-e', format + ' ""'], Uint8Array.of(0, 17, 255));
    assert.deepEqual(result, general);
  });
}

test('byte hex retains every byte across repeated blocks and output batches', async () => {
  const input = Uint8Array.from({ length: 18000 }, (_, index) => Math.floor(index / 3) % 256);
  for (const verbose of [false, true]) {
    const args = [...(verbose ? ['-v'] : []), '-e'];
    const specialized = await run([...args, '1/1 "%02x"'], input);
    const general = await run([...args, '1/1 "%02x" ""'], input);
    assert.deepEqual(specialized, general);
  }
});
