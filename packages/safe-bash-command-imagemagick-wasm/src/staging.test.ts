import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits } from 'safe-bash-media-wasm';
import { runMagickFiles } from './script-files.js';

const { receiveReply } = await import(new URL('./transport.js', import.meta.resolve('safe-bash-media-wasm')).href);

test('private staging can exceed the guest heap capacity and releases actual allocations', async () => {
  const fs = createMemoryFuseFileSystem();
  let live = 0, peak = 0, diagnostic = '';
  try {
    const result = await runMagickFiles({ command: 'magick', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
      stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        live += bytes; peak = Math.max(peak, live);
        return () => { live -= bytes; };
      } },
    }, {
      source: `async function createMedia() {
        const { parentPort, workerData } = require('node:worker_threads');
        const control = new Int32Array(workerData.shared, 0, 4), payload = new Uint8Array(workerData.shared, 16);
        const receiveReply = ${receiveReply.toString()};
        function request(op, ...args) {
          parentPort.postMessage({ op, args });
          const reply = receiveReply(control, payload);
          if (reply.error) throw new Error(reply.error.message);
          return reply.value;
        }
        const fd = request('open', workerData.env.MAGICK_TEMPORARY_PATH + '/scratch', 66, 384);
        request('ftruncate', fd, 33 * 1024 * 1024);
        request('close', fd);
        parentPort.postMessage({ exitCode: 0 });
        await new Promise(() => {});
      }`,
      module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)), threaded: false,
    }, mediaWasmLimits({ memoryBytes: 32 * 1024 * 1024 }));
    assert.equal(result.exitCode, 0, diagnostic);
    assert.ok(peak > 65 * 1024 * 1024, 'staging and guest memory are both admitted');
    assert.equal(live, 0);
    assert.deepEqual(await readFuseDirectory(fs, '/'), []);
  } finally { await fs.destroy(); }
});
