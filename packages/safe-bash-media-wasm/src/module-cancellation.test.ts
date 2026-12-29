import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';

const module = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
const source = `async function createMedia() {
  require('node:worker_threads').parentPort.postMessage({ exitCode: 0 });
  await new Promise(() => {});
}`;

for (const reason of [new Error('first refusal'), undefined]) {
  test(`filesystem dispatch preserves the first owner refusal: ${String(reason)}`, async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const fs = createMemoryFuseFileSystem();
    let checks = 0, reserved = 0;
    try {
      await assert.rejects(runMediaWasm({ command: 'media', args: [], cwd: '/', env: {}, fs,
        stdin: toByteSource(''), signal: new AbortController().signal,
        stdout: { async write() { assert.fail('unexpected output'); } },
        stderr: { async write() { assert.fail('unexpected diagnostic'); } },
        checkBudget() {
          if (++checks === 2) throw reason;
          if (checks > 2) throw new Error('later refusal must not replace the first');
        },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      }, { module, threaded: false, source: `async function createMedia() {
        require('node:worker_threads').parentPort.postMessage({ op: 'readdir', args: ['/'] });
        await new Promise(() => {});
      }` }, mediaWasmLimits()), error => error === reason);
      assert.equal(checks, 2);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test('unlimited execution creates no deadline and still respects owner cancellation', async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error('owner cancelled');
  let reserved = 0;
  const timeout = t.mock.method(globalThis, 'setTimeout');
  try {
    const execution = runMediaWasm({ command: 'media', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write() { assert.fail('unexpected diagnostic'); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }, { source, module: new Promise<WebAssembly.Module>(() => {}), threaded: false },
    mediaWasmLimits({ memoryBytes: Infinity, timeoutMs: Infinity, maxOperations: Infinity }));
    const rejected = assert.rejects(execution, error => error === reason);
    assert.equal(reserved, 256 * 1024 * 1024 + 2 * 65536);
    assert.equal(timeout.mock.callCount(), 0);
    controller.abort(reason);
    await rejected;
    assert.equal(reserved, 0);
  } finally {
    controller.abort(reason);
    await fs.destroy();
  }
});

for (const mode of ['abort', 'deadline', 'budget', 'undefined budget'] as const) {
  test(`${mode} retires a pending module without cancelling shared compilation`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = mode === 'undefined budget' ? undefined : new Error(mode);
    const compilation = Promise.withResolvers<WebAssembly.Module>();
    const runtime = { source, module: compilation.promise, threaded: false };
    let reserved = 0, releases = 0, workers = 0, diagnostics = '', failBudget = false, settled = false;
    const hook = createHook({ init(_id, type) { if (type === 'WORKER') workers++; } }).enable();
    const context: CommandContext = {
      command: 'media', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: controller.signal,
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
      checkBudget() { if (failBudget) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; releases++; }; } },
    };
    const limits = mediaWasmLimits({ memoryBytes: 32 * 1024 * 1024, timeoutMs: 100 });
    const execution = runMediaWasm(context, runtime, limits).then(
      result => { settled = true; return { result }; },
      error => { settled = true; return { error }; },
    );
    try {
      assert.equal(reserved, limits.memoryBytes + 2 * 65536);
      if (mode === 'abort') controller.abort(reason);
      else if (mode === 'deadline') t.mock.timers.tick(100);
      else { failBudget = true; t.mock.timers.tick(10); }
      await setImmediate();
      assert.equal(settled, true, 'execution must settle while compilation is pending');
      const outcome = await execution;
      if (mode === 'deadline') {
        assert.deepEqual(outcome, { result: { exitCode: 1 } });
        assert.equal(diagnostics, 'media: Media execution deadline exceeded\n');
      } else {
        assert.ok('error' in outcome);
        assert.equal(outcome.error, reason);
        assert.equal(diagnostics, '');
      }
      assert.equal(reserved, 0);
      assert.equal(releases, 1);
      assert.equal(workers, 0);
      t.mock.timers.reset();
      // Another invocation still owns the same pending compilation.
      failBudget = false;
      const neighbor = runMediaWasm({ ...context, signal: AbortSignal.timeout(2000) }, runtime,
        mediaWasmLimits({ memoryBytes: limits.memoryBytes }));
      compilation.resolve(module);
      assert.deepEqual(await neighbor, { exitCode: 0 });
      await setImmediate();
      assert.equal(workers, 1, 'late compilation must start only the live invocation');
      assert.equal(reserved, 0);
      assert.equal(releases, 2);
    } finally {
      compilation.resolve(module);
      await execution;
      hook.disable();
      await fs.destroy();
    }
  });
}

test('module rejection reports its diagnostic and releases memory', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0, releases = 0, diagnostic = '';
  try {
    const result = await runMediaWasm({ command: 'media', args: [], cwd: '/', env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() { assert.fail('unexpected output'); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; releases++; }; } },
    }, { source, module: Promise.reject(new Error('compilation failed')), threaded: false }, mediaWasmLimits());
    assert.deepEqual(result, { exitCode: 1 });
    assert.equal(diagnostic, 'media: compilation failed\n');
    assert.equal(reserved, 0);
    assert.equal(releases, 1);
  } finally { await fs.destroy(); }
});
