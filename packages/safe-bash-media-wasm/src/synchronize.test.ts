import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, FsError } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';
import { receiveReply } from './transport.js';

for (const existing of [false, true]) for (const mode of ['success', 'failure', 'absent', 'ordinary'] as const) {
  test(`media synchronized acquisition: ${mode}, existing=${existing}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const before = new TextEncoder().encode('KEEP');
    if (existing) await writeFuseFile(fs, '/output', before);
    const acquisitions: unknown[] = [], synced: boolean[] = [];
    const open = fs.open.bind(fs), create = fs.create!.bind(fs), fsync = fs.fsync!.bind(fs);
    fs.open = (ino, options) => { acquisitions.push(options?.synchronization); return open(ino, options); };
    fs.create = (parent, name, options) => { acquisitions.push(options.synchronization); return create(parent, name, options); };
    fs.fsync = (ino, fh, dataOnly, options) => {
      synced.push(dataOnly);
      if (mode === 'failure') throw new FsError('EIO');
      return fsync(ino, fh, dataOnly, options);
    };
    if (mode === 'absent' || mode === 'ordinary') delete fs.fsync;
    let diagnostics = '';
    try {
      const result = await runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
        stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
        stdout: { async write() {} }, stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
      }, {
        source: `async function createMedia() {
          const { parentPort, workerData } = require('node:worker_threads');
          const control = new Int32Array(workerData.shared, 0, 4), payload = new Uint8Array(workerData.shared, 16);
          const receiveReply = ${receiveReply.toString()};
          const request = (op, ...args) => {
            parentPort.postMessage({op, args});
            const reply = receiveReply(control, payload);
            if (reply.error) throw new Error(reply.error.message);
            return reply.value;
          };
          const handle = request('${mode === 'ordinary' ? 'open' : 'openSynchronized'}', '/output', 578, 438);
          request('write', handle, Uint8Array.of(1, 2, 3), 0);
          ${mode === 'ordinary' ? '' : "request('sync', handle, false);"}
          request('close', handle);
          parentPort.postMessage({exitCode: 0});
          return new Promise(() => {});
        }`,
        module: await WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)), threaded: false,
      }, mediaWasmLimits());
      assert.equal(result.exitCode, mode === 'absent' || mode === 'failure' ? 1 : 0, diagnostics);
      if (mode === 'absent') {
        assert.ok(diagnostics.includes('ENOTSUP'), diagnostics);
        assert.deepEqual(acquisitions, []);
        if (existing) assert.deepEqual(await readFuseFile(fs, '/output'), before);
        else await assert.rejects(readFuseFile(fs, '/output'), { code: 'ENOENT' });
      } else {
        assert.deepEqual(acquisitions, [mode === 'ordinary' ? undefined : 'all']);
        assert.deepEqual(await readFuseFile(fs, '/output'), Uint8Array.of(1, 2, 3));
        assert.deepEqual(synced, mode === 'ordinary' ? [] : [false]);
        if (mode === 'failure') assert.ok(diagnostics.includes('EIO'), diagnostics);
      }
    } finally { await fs.destroy(); }
  });
}
