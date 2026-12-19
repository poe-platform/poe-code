import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';

test('a closed output pipe preserves its failure and releases the worker reservation', async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new FsError('EPIPE');
  let reserved = 0, diagnostics = '';
  try {
    await assert.rejects(runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: AbortSignal.timeout(1000),
      stdout: { async write() { throw reason; } },
      stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }, {
      source: 'async function createMedia(options) { options.print("payload"); throw new Error("sink failure was ignored"); }',
      module: await WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)), threaded: false,
    }, mediaWasmLimits()), error => error === reason);
    assert.equal(diagnostics, '');
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
