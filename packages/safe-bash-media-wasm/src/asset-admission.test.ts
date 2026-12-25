import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';

for (const denied of [false, true]) test(`deferred asset loading respects memory admission (${denied ? 'denied' : 'accepted'})`, async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error('memory refused');
  let loads = 0, reserved = 0;
  const result = runMediaWasm({ command: 'media', args: [], cwd: '/', env: {}, fs,
    signal: AbortSignal.timeout(2000), stdin: toByteSource(''),
    stdout: { async write() { assert.fail('unexpected output'); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    memoryBudget: { reserve(bytes) {
      if (denied) throw reason;
      reserved += bytes;
      return () => { reserved -= bytes; };
    } },
  }, async signal => {
    loads++; signal.throwIfAborted();
    assert.ok(reserved > 0);
    return { source: `async function createMedia() {
      require('node:worker_threads').parentPort.postMessage({exitCode:0});
      await new Promise(()=>{});
    }`, module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)), threaded: false };
  }, mediaWasmLimits());
  try {
    if (denied) await assert.rejects(result, error => error === reason);
    else assert.deepEqual(await result, { exitCode: 0 });
    assert.equal(loads, denied ? 0 : 1);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});

test('execution admits memory before loading assets and retains it until cancelled reads settle', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error('cancel assets'), pending = Promise.withResolvers<void>();
  let reserved = 0, releases = 0, started = false, settled = false, loadSignal: AbortSignal | undefined;
  const result = runMediaWasm({ command: 'media', args: [], cwd: '/', env: {}, fs,
    signal: controller.signal, stdin: toByteSource(''),
    stdout: { async write() { assert.fail('unexpected output'); } },
    stderr: { async write() { assert.fail('unexpected diagnostic'); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; releases++; }; } },
  }, async signal => {
    started = true; loadSignal = signal;
    assert.ok(reserved > 0);
    await pending.promise;
    signal.throwIfAborted();
    throw new Error('expected cancellation');
  }, mediaWasmLimits()).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
  try {
    await setImmediate();
    assert.equal(started, true);
    controller.abort(reason);
    await setImmediate();
    assert.equal(loadSignal?.aborted, true);
    assert.equal(settled, false);
    assert.ok(reserved > 0);
    pending.resolve();
    const outcome = await result;
    assert.ok('error' in outcome);
    assert.equal(outcome.error, reason);
    assert.equal(reserved, 0);
    assert.equal(releases, 1);
  } finally { pending.resolve(); await result; await fs.destroy(); }
});
