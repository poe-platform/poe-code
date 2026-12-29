import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';
import { receiveReply } from './transport.js';

for (const policy of [undefined, 'maxInputBytes', 'maxOutputBytes', 'maxFileBytes', 'maxOpenFiles', 'maxDirectoryEntries', 'maxOperations'] as const) {
  test(`media I/O with ${policy ?? 'no caller quotas'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input', Uint8Array.of(65, 66));
      await writeFuseFile(fs, '/other', Uint8Array.of(67));
      const result = await runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
        stdin: toByteSource('CD'), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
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
          request('readdir', '/');
          const input = request('open', '/input', 0, 0);
          const output = request('open', '/output', 66, 384);
          const bytes = request('read', input, 2, 0);
          request('write', output, bytes, 0);
          request('ftruncate', output, 3);
          request('stdout', bytes);
          request('stdout', request('stdin', 2));
          request('close', input);
          request('close', output);
          parentPort.postMessage({ exitCode: 0 });
          await new Promise(() => {});
        }`,
        module: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)), threaded: false,
      }, mediaWasmLimits(policy ? { [policy]: 1 } : {}));
      assert.equal(result.exitCode, policy ? 1 : 0, stderr);
      if (policy) assert.notEqual(stderr, '');
      else {
        assert.equal(stderr, '');
        assert.equal(stdout, 'ABCD');
        assert.deepEqual(await readFuseFile(fs, '/output'), Uint8Array.of(65, 66, 0));
      }
    } finally { await fs.destroy(); }
  });
}
