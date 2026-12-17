import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { iterateFuseDirectory, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';

test('information commands print useful output without reading input or writing files', async () => {
  for (const [flag, expected] of [
    ['--help-extra', 'Page segmentation modes'],
    ['--help-psm', '13'],
    ['--help-oem', 'LSTM'],
    ['--print-parameters', 'tessedit_pageseg_mode\t6\t'],
    ['--help', 'Usage:'],
    ['--version', 'tesseract '],
  ]) {
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = '', stderr = '';
      const result = await createTesseractCommand().execute({
        command: 'tesseract', args: ['--tessdata-dir', '/missing', flag!], fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { assert.fail('information must not read stdin'); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.ok(stdout.includes(expected!), stdout);
      assert.equal(stderr, '');
      for await (const entry of iterateFuseDirectory(fs, '/')) assert.fail(`unexpected file: ${entry.name}`);
    } finally { await fs.destroy(); }
  }
});

test('virtual TESSDATA_PREFIX selects models and an explicit directory takes precedence', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const directory of ['environment', 'explicit']) {
      await mkdirFusePath(fs, `/${directory}`);
      await writeFuseFile(fs, `/${directory}/${directory}.traineddata`, new Uint8Array());
    }
    for (const explicit of [false, true]) {
      let stdout = '', stderr = '';
      const result = await createTesseractCommand().execute({
        command: 'tesseract', args: ['--list-langs', ...(explicit ? ['--tessdata-dir', '/explicit'] : [])], fs, cwd: '/', env: { TESSDATA_PREFIX: 'environment' }, signal: new AbortController().signal,
        stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, `List of available languages (1):\n${explicit ? 'explicit' : 'environment'}\n`);
      assert.equal(stderr, '');
    }
  } finally { await fs.destroy(); }
});

test('information output respects the output byte limit', async () => {
  for (const flag of ['--help', '--print-parameters']) {
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = '', stderr = '';
      const result = await createTesseractCommand({ limits: { maxOutputBytes: 1 } }).execute({
        command: 'tesseract', args: [flag], fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, '');
      assert.ok(stderr.includes('output byte limit'));
    } finally { await fs.destroy(); }
  }
});

test('recognition reads models from the virtual environment directory', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/models');
    const model = await readFile(new URL('../../tesseract-rust/assets/eng.traineddata', import.meta.url));
    const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
    for (const valid of [true, false]) {
      await writeFuseFile(fs, '/models/custom.traineddata', valid ? model : new Uint8Array());
      let stdout = '', stderr = '';
      const result = await createTesseractCommand().execute({
        command: 'tesseract', args: ['stdin', 'stdout', '-l', 'custom'], fs, cwd: '/', env: { TESSDATA_PREFIX: '/models' }, signal: new AbortController().signal,
        stdin: toByteSource(image), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, valid ? 0 : 1, stderr);
      if (valid) assert.ok(stdout.includes('HELLO WORLD'));
      else { assert.equal(stdout, ''); assert.ok(stderr.length > 0); }
    }
  } finally { await fs.destroy(); }
});
