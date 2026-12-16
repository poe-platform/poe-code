import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createOcrmypdfCommand } from './index.js';

test('selected-page processing and redo reach the engine without changing the virtual input', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url));
    await writeFuseFile(fs, '/input.pdf', input);
    const execute = async (args: string[]) => {
      let stderr = '';
      const result = await createOcrmypdfCommand().execute({
        command: 'ocrmypdf', args, fs, cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stderr };
    };
    assert.deepEqual(await execute(['--output-type=pdf', '--pages=1', '--clean-final', '--remove-background', '/input.pdf', '/first.pdf']), { exitCode: 0, stderr: '' });
    assert.deepEqual(await execute(['--output-type=pdf', '--redo-ocr', '--clean', '--rotate-pages', '--rotate-pages-threshold=1000', '/first.pdf', '/result.pdf', '--sidecar', '/text.txt']), { exitCode: 0, stderr: '' });
    assert.match(new TextDecoder().decode(await readFuseFile(fs, '/text.txt')), /HELLO WORLD/);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pdf')), input);
    const pdf = await readFuseFile(fs, '/result.pdf');
    const sidecar = await readFuseFile(fs, '/text.txt');
    const rejected = await execute(['--redo-ocr', '--clean-final', '/input.pdf', '/result.pdf', '--sidecar', '/text.txt']);
    assert.notEqual(rejected.exitCode, 0);
    assert.match(rejected.stderr, /cannot be combined/);
    assert.deepEqual(await readFuseFile(fs, '/result.pdf'), pdf);
    assert.deepEqual(await readFuseFile(fs, '/text.txt'), sidecar);
  } finally {
    await fs.destroy();
  }
});
