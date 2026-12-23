import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { tesseractCommands } from '../../src/commands/tesseract/index.js';

test('published Tesseract discovers injected models and recognizes a language list through the shell', async context => {
  const second = await readFile(new URL('../../../tesseract-rust/assets/eng.traineddata', import.meta.url));
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(tesseractCommands({ models: { second } }));
  context.after(() => shell.dispose());
  const languages = await shell.exec('tesseract --list-langs');
  assert.deepEqual([languages.exitCode, languages.stderr, languages.stdout], [0, '', 'List of available languages (3):\neng\nosd\nsecond\n']);
  const image = await readFile(new URL('../../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
  const recognized = await shell.exec('tesseract stdin stdout -l eng+second', { stdin: image });
  assert.deepEqual([recognized.exitCode, recognized.stderr], [0, 'Estimating resolution as 720\n']);
  assert.match(recognized.stdout, /HELLO WORLD/);
});
