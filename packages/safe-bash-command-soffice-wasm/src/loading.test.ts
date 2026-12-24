import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { runSofficeWasm } from '../dist/run.js';
import type { SofficeLimits } from '../dist/index.js';

const limits: SofficeLimits = { memoryBytes: 1073741824, maxInputBytes: 1024, maxOutputBytes: 1024,
  maxFileBytes: 1024, maxOpenFiles: 8, maxOperations: 100, timeoutMs: 1000 };

test('rejected memory admission never starts the asset loader', async () => {
  const fs = createMemoryFuseFileSystem(), denied = new Error('memory refused'); let loads = 0;
  try {
    await assert.rejects(runSofficeWasm({ command: 'soffice', args: ['--version'], fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) { assert.ok(bytes > 1.5 * 1024 ** 3); throw denied; } },
    }, async () => { loads++; throw new Error('must not load'); }, limits), error => error === denied);
    assert.equal(loads, 0);
  } finally { await fs.destroy(); }
});

test('cancellation interrupts an in-flight asset wait and releases its admission', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel loading');
  let reserved = 0, loaderAborted = false;
  try {
    await assert.rejects(runSofficeWasm({ command: 'soffice', args: ['--version'], fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal,
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }, async (_directory, _read, signal) => {
      assert.ok(reserved > 0);
      return new Promise((_resolve, reject) => {
        signal!.addEventListener('abort', () => { loaderAborted = true; reject(signal!.reason); }, { once: true });
        controller.abort(reason);
      });
    }, limits), error => error === reason);
    assert.equal(loaderAborted, true);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
