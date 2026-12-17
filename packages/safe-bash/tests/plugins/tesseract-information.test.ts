import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { tesseractCommands } from '../../src/commands/tesseract/index.js';

test('published Tesseract prints information and uses the shell model environment', async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(tesseractCommands());
  context.after(() => shell.dispose());
  const help = await shell.exec('tesseract --help-oem');
  assert.deepEqual([help.exitCode, help.stderr], [0, '']);
  assert.ok(help.stdout.includes('LSTM'));
  await writeFuseFile(fs, '/custom.traineddata', new Uint8Array());
  const languages = await shell.exec('TESSDATA_PREFIX=/ tesseract --list-langs');
  assert.deepEqual([languages.exitCode, languages.stderr, languages.stdout], [0, '', 'List of available languages (1):\ncustom\n']);
});

test('published Tesseract rejects oversized information before writing stdout', async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(tesseractCommands({ limits: { maxOutputBytes: 1 } }));
  context.after(() => shell.dispose());
  const result = await shell.exec('tesseract --print-parameters');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.includes('output byte limit'));
});
