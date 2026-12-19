import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from '../../src/contracts/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { createTesseractCommand } from '../../src/commands/tesseract/index.js';

for (const input of ['input', 'stdin']) {
  test(`published Tesseract preserves the input owner's refusal for ${input}`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    const bytes = Uint8Array.of(1, 2);
    const original = new TextEncoder().encode('original');
    await writeFuseFile(fs, '/input', bytes);
    await writeFuseFile(fs, '/out.txt', original);
    const reason = new Error('owner refused image input');
    const totals: number[] = [];
    await assert.rejects(async () => createTesseractCommand().execute({
      command: 'tesseract', args: createCommandArguments([input, 'out', 'txt']).args,
      cwd: '/', env: {}, fs, stdin: toByteSource(bytes), signal: new AbortController().signal,
      stdout: { async write() { assert.fail('unexpected stdout'); } },
      stderr: { async write() {} },
      inputBudget: { maxBytes: 1, check(total) { totals.push(total); if (total > 1) throw reason; } },
    }), error => error === reason);
    assert.deepEqual(totals, [2]);
    assert.deepEqual(await readFuseFile(fs, '/out.txt'), original);
  });
}
