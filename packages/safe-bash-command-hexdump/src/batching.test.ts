import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { registerYieldCheckpoint } from 'safe-bash-contracts/yield';
import { filesystemOutputBudgets } from 'safe-bash-contracts/filesystem-output-budget';
import { run } from './test-helpers.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const input = Uint8Array.from({ length: 16384 }, (_, index) => (index * 37 + Math.floor(index / 256)) % 256);
// Canonical util-linux layout, built independently of the command formatter.
const expected = Array.from({ length: input.length / 16 }, (_, row) => {
  const block = input.subarray(row * 16, row * 16 + 16);
  const hex = Array.from(block, byte => byte.toString(16).padStart(2, '0'));
  const ascii = Array.from(block, byte => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.').join('');
  return `${(row * 16).toString(16).padStart(8, '0')}  ${hex.slice(0, 8).join(' ')}  ${hex.slice(8).join(' ')}  |${ascii}|\n`;
}).join('') + '00004000\n';

const ampleLimits = [{ maxOutputBytes: 1048576 }, { maxBufferedBytes: 8388608 }, { maxWork: 100000000 }];
for (const limits of ampleLimits) {
  for (const quota of [158, 159, 237, 246, 16353, 16354, expected.length]) {
    test(`parent budget retains rows and batches: ${quota}, ${JSON.stringify(limits)}`, async () => {
      const registerCleanup = () => {};
      const refused = new Error('parent quota');
      const chunks: Uint8Array[] = [];
      let written = 0;
      const parent = { sinkBudget: (sink: import('safe-bash-contracts').ByteSink) => sink, remainingBytes: () => quota - written };
      filesystemOutputBudgets.set(registerCleanup, parent);
      const execution = run(['-C', '-v'], input, { limits }, {
        registerCleanup,
        stdout: { async write(chunk) {
          if (chunk.length > parent.remainingBytes()) throw refused;
          chunks.push(chunk.slice());
          written += chunk.length;
        } },
        stderr: { async write() { assert.fail('parent refusal must propagate'); } },
      });
      if (quota < expected.length) await assert.rejects(execution, error => error === refused);
      else {
        assert.equal((await execution).exitCode, 0);
        assert.ok(chunks.length <= 12, `expected batches, got ${chunks.length} writes`);
      }
      assert.equal(Buffer.concat(chunks).toString(), expected.slice(0, quota === expected.length ? quota : Math.floor(quota / 79) * 79));
      assert.equal(chunks[0]!.length, 79);
    });
  }
}

for (const limits of ampleLimits) {
  test(`ample finite limits coalesce canonical rows: ${JSON.stringify(limits)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/input', input);
    let releases = 0;
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { releases++; await release(...args); };
    const chunks: Uint8Array[] = [];
    const result = await run(['-C', '-v', '/input'], undefined, { limits }, {
      fs,
      stdout: { async write(value) { chunks.push(value.slice()); } },
    });
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(fs, '/input'), input);
    assert.equal(result.exitCode, 0, Buffer.from(result.stderr, 'hex').toString());
    assert.equal(Buffer.concat(chunks).toString(), expected);
    assert.ok(chunks.length <= 12, `expected bounded batches, got ${chunks.length} writes`);
    assert.equal(chunks[0]!.length, 79, 'the first row is delivered immediately');
    assert.ok(chunks.every(chunk => chunk.length <= 16384));
  });
}

// These prefixes were recorded before batching, when each finite allowance
// selected per-row writes. Memory pressure must shrink batches, not reject input
// that fitted with per-row writes.
for (const [limits, size, outputBytes, diagnostic] of [
  [{ maxOutputBytes: 405 }, 16384, 395, 'output bytes'],
  [{ maxWork: 2000 }, 512, 869, 'work'],
  [{ maxWork: 4000 }, 512, 2133, 'work'],
  [{ maxBufferedBytes: 17000 }, 16384, 0, 'buffered bytes'],
  [{ maxBufferedBytes: 17200 }, 16384, 80905, ''],
] as const) {
  test(`binding allowance preserves admitted output: ${JSON.stringify(limits)}`, async () => {
    let returned = 0;
    const result = await run(['-C', '-v'], undefined, { limits }, {
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield input.subarray(0, size); } finally { returned++; }
      } },
    });
    assert.equal(result.exitCode, diagnostic ? 1 : 0);
    assert.equal(Buffer.from(result.stdout, 'hex').toString(), expected.slice(0, outputBytes));
    assert.equal(Buffer.from(result.stderr, 'hex').toString(), diagnostic ? `hexdump: ${diagnostic} limit exceeded\n` : '');
    assert.equal(returned, 1);
  });
}

for (const limits of ampleLimits) {
  for (const cancellation of ['none', 'caller', 'consumer'] as const) {
    test(`held batch drains before cleanup: ${JSON.stringify(limits)}, ${cancellation}`, async () => {
      const entered = deferred(), releaseWrite = deferred();
      const returning = deferred(), releaseReturn = deferred();
      const caller = new AbortController(), consumer = new AbortController();
      let pulls = 0, returns = 0, writes = 0, settled = false;
      const chunks: Uint8Array[] = [];
      const execution = run(['-C', '-v'], undefined, { limits }, {
        signal: caller.signal,
        stdin: { async *[Symbol.asyncIterator]() {
          try { pulls++; yield input; pulls++; }
          finally { returns++; returning.resolve(); await releaseReturn.promise; }
        } },
        stdout: { async write() { assert.fail('owned output required'); }, ownedOutput: {
          consumerClosed: consumer.signal,
          async write(value) {
            chunks.push(value.slice());
            if (++writes === 2) { entered.resolve(); await releaseWrite.promise; }
          },
        } },
      });
      void execution.then(() => { settled = true; }, () => { settled = true; });
      try {
        await entered.promise;
        assert.ok(chunks[1]!.length > 79, 'hold a coalesced batch, not the first row');
        if (cancellation === 'caller') caller.abort(false);
        if (cancellation === 'consumer') consumer.abort(false);
        await setImmediate();
        assert.deepEqual({ settled, pulls, returns, writes }, { settled: false, pulls: 1, returns: 0, writes: 2 });
        releaseWrite.resolve();
        await returning.promise;
        await setImmediate();
        assert.equal(settled, false, 'cleanup must drain the actual iterator return');
        assert.equal(returns, 1);
        releaseReturn.resolve();
        if (cancellation === 'none') {
          assert.equal((await execution).exitCode, 0);
          assert.equal(Buffer.concat(chunks).toString(), expected);
        } else {
          await assert.rejects(execution, error => error === false);
          assert.equal(writes, 2);
          assert.equal(pulls, 1);
        }
      } finally {
        releaseWrite.resolve(); releaseReturn.resolve(); await execution.catch(() => {});
      }
    });
  }

  test(`checkpoint cancellation discards a pending batch: ${JSON.stringify(limits)}`, async () => {
    const caller = new AbortController();
    let writes = 0, returned = 0;
    registerYieldCheckpoint(caller.signal, () => { if (writes) caller.abort(false); });
    await assert.rejects(run(['-C', '-v'], undefined, { limits }, {
      signal: caller.signal,
      stdin: { async *[Symbol.asyncIterator]() { try { yield input; } finally { returned++; } } },
      stdout: { async write(value) { assert.equal(value.length, 79); writes++; } },
    }), error => error === false);
    assert.equal(writes, 1);
    assert.equal(returned, 1);
  });

  test(`consumer refusal releases the input file: ${JSON.stringify(limits)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/input', input);
    let releases = 0, writes = 0;
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { releases++; await release(...args); };
    await assert.rejects(run(['-C', '-v', '/input'], undefined, { limits }, {
      fs,
      stdout: { async write() { if (++writes === 2) throw false; } },
    }), error => error === false);
    assert.equal(writes, 2);
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(fs, '/input'), input);
  });
}
