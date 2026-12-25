import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';

// Bun cannot synchronize patched built-in ESM exports; real-engine tests run on both runtimes.
const nodeOnly = { skip: 'Bun' in globalThis };
const source = `async function createMedia() {
  require('node:worker_threads').parentPort.postMessage({exitCode:0});
  await new Promise(()=>{});
}`;
let sequence = 0;
async function fresh() {
  return await import(`../dist/index.js?assets=${sequence++}`) as typeof import('../dist/index.js');
}

for (const mode of ['memory', 'engine-memory', 'budget', 'abort', 'deadline', 'success'] as const) {
  test(`asset loading observes ${mode} before release`, nodeOnly, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(mode);
    let unblock!: () => void;
    const pending = { promise: new Promise<void>(resolve => { unblock = resolve; }), resolve: () => unblock() };
    const original = fsPromises.readFile;
    let reads = 0, reserved = 0, minimumReserved = Infinity, settled = false, diagnostic = "";
    const signals: (AbortSignal | undefined)[] = [];
    t.mock.method(fsPromises, 'readFile', async (...args: Parameters<typeof original>) => {
      const [path, options] = args;
      if (!(path instanceof URL) || !path.pathname.includes('/runtime/duckdb.')) return original(...args);
      reads++; minimumReserved = Math.min(minimumReserved, reserved);
      const signal = typeof options === 'object' && options ? options.signal as AbortSignal | undefined : undefined;
      signals.push(signal);
      if (mode === 'abort' || mode === 'deadline') await pending.promise;
      signal?.throwIfAborted();
      return path.pathname.endsWith('.cjs') ? source : Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const context: CommandContext = { command: 'duckdb', args: [], cwd: '/', env: {}, fs,
      signal: controller.signal, stdin: toByteSource(''),
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
      checkBudget() { if (mode === 'budget') throw reason; },
      memoryBudget: { reserve(bytes) {
        if (mode === 'memory' || mode === 'engine-memory' && reserved > 0) throw reason;
        reserved += bytes; return () => { reserved -= bytes; };
      } },
    };
    const api = await fresh();
    const execution = Promise.resolve(api.createDuckdbCommand({ limits: { timeoutMs: mode === 'deadline' ? 10 : 2000 } }).execute(context))
      .then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
    try {
      await setImmediate();
      if (mode === 'abort' || mode === 'deadline') {
        if (mode === 'abort') controller.abort(reason);
        else await setTimeout(30);
        await setImmediate();
        assert.equal(reads, 2);
        assert.ok(signals.every(signal => signal?.aborted));
        assert.equal(settled, false);
        assert.ok(reserved >= 192 * 1024 * 1024);
        pending.resolve();
      }
      const outcome = await execution;
      if (mode === 'success') {
        assert.deepEqual(outcome, { value: { exitCode: 0 } });
        assert.ok(minimumReserved >= 192 * 1024 * 1024);
        assert.ok(signals.every(signal => signal instanceof AbortSignal));
      } else if (mode === 'deadline') {
        assert.deepEqual(outcome, { value: { exitCode: 1 } });
        assert.match(diagnostic, /deadline/i);
      } else {
        assert.ok('error' in outcome);
        assert.equal(outcome.error, reason);
      }
      if (mode === 'memory' || mode === 'engine-memory' || mode === 'budget') assert.equal(reads, 0);
      assert.equal(reserved, 0);
      if (mode === 'abort' || mode === 'deadline') {
        assert.deepEqual(await api.createDuckdbCommand().execute({ ...context, signal: new AbortController().signal }), { exitCode: 0 });
        assert.equal(reads, 4, 'cancelled assets must be read again');
        assert.equal(reserved, 0);
      }
    } finally { pending.resolve(); await execution; await fs.destroy(); }
  });
}

test('explicit preload retries after failed reads and caches completed assets', nodeOnly, async t => {
  const original = fsPromises.readFile, reason = new Error('failed source read');
  let reads = 0, fail = true;
  t.mock.method(fsPromises, 'readFile', async (...args: Parameters<typeof original>) => {
    const [path] = args;
    if (!(path instanceof URL) || !path.pathname.includes('/runtime/duckdb.')) return original(...args);
    reads++;
    if (fail) throw reason;
    return path.pathname.endsWith('.cjs') ? source : Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const api = await fresh();
  await assert.rejects(api.preloadDuckdbWasm(), error => error === reason);
  fail = false;
  const runtime = await api.preloadDuckdbWasm();
  assert.equal(await api.preloadDuckdbWasm(), runtime);
  assert.equal(reads, 4);
});
