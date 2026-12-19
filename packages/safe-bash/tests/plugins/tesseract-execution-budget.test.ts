import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from '../../src/contracts/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { createTesseractCommand } from '../../src/commands/tesseract/index.js';

test('bundled Tesseract propagates owner refusal before acquiring input', async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode('original');
  await writeFuseFile(fs, '/out.txt', original);
  const reason = new Error('owner refused OCR work');
  let checks = 0;
  try {
    await assert.rejects(async () => createTesseractCommand().execute({
      command: 'tesseract', args: ['missing-input', 'out', 'txt'],
      cwd: '/', env: {}, fs, stdin: toByteSource(''),
      signal: new AbortController().signal,
      stdout: { async write() { assert.fail('unexpected stdout'); } },
      stderr: { async write() { assert.fail('unexpected stderr'); } },
      checkBudget() { checks++; throw reason; },
    }), error => error === reason);
    assert.equal(checks, 1);
    assert.deepEqual(await readFuseFile(fs, '/out.txt'), original);
  } finally { await fs.destroy(); }
});
