import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';

const runtime = {
  source: `async function createMedia(options) {
    options.print("report");
    require("node:worker_threads").parentPort.postMessage({exitCode: 0});
    await new Promise(() => {});
  }`,
  module: WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)),
  threaded: false,
};

for (const reason of [Object.assign(new Error('owner refused memory'), { name: 'BudgetExceededError' }), undefined]) {
  test(`memory rejection propagates before allocation: ${String(reason)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    let allocations = 0, reservations = 0, writes = 0;
    t.mock.method(globalThis, 'SharedArrayBuffer', new Proxy(SharedArrayBuffer, {
      construct(target, args) { allocations++; return Reflect.construct(target, args); },
    }));
    try {
      await assert.rejects(runMediaWasm({ command: 'ffprobe', args: [], cwd: '/', env: {}, fs,
        stdin: toByteSource(''), signal: new AbortController().signal,
        stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
        memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); reservations++; throw reason; } },
      }, runtime, mediaWasmLimits()), error => error === reason);
      assert.equal(reservations, 1);
      assert.equal(allocations, 0);
      assert.equal(writes, 0);
    } finally { await fs.destroy(); }
  });
}

test('allocation failure releases the admitted reservation', async t => {
  const fs = createMemoryFuseFileSystem(), reason = new Error('allocation failed');
  let live = 0, releases = 0;
  t.mock.method(globalThis, 'SharedArrayBuffer', new Proxy(SharedArrayBuffer, {
    construct() { assert.ok(live > 0); throw reason; },
  }));
  try {
    await assert.rejects(runMediaWasm({ command: 'ffprobe', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; releases++; }; } },
    }, runtime, mediaWasmLimits()), error => error === reason);
    assert.equal(live, 0);
    assert.equal(releases, 1);
  } finally { await fs.destroy(); }
});

for (const mode of ['success', 'cancel', 'output failure']) test(`one reservation is retired on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error(mode);
  let live = 0, reservations = 0, releases = 0, output = '';
  try {
    const execution = runMediaWasm({ command: 'ffprobe', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: controller.signal,
      stdout: { async write(bytes) {
        assert.ok(live > 0);
        if (mode === 'cancel') controller.abort(reason);
        if (mode === 'output failure') throw reason;
        output += new TextDecoder().decode(bytes);
      } }, stderr: { async write() { assert.fail('unexpected diagnostic'); } },
      memoryBudget: { reserve(bytes) { live += bytes; reservations++; return () => { live -= bytes; releases++; }; } },
    }, runtime, mediaWasmLimits());
    if (mode === 'success') {
      assert.deepEqual(await execution, { exitCode: 0 });
      assert.equal(output, 'report\n');
    } else await assert.rejects(execution, error => error === reason);
    assert.equal(reservations, 1);
    assert.equal(releases, 1);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});
