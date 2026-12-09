import { writeFuseFile, readFuseFile } from '@poe-platform/safe-fs/core';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Shell, createMemoryFuseFileSystem } from '@poe-platform/safe-bash';
import { tesseractCommands } from '@poe-platform/safe-bash/commands/tesseract';
import { ocrmypdfCommands } from '@poe-platform/safe-bash/commands/ocrmypdf';

const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, '/scan.png', await readFile(new URL('./ocr-english.png', import.meta.url)));
await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('./ocr-scanned.pdf', import.meta.url)));
const shell = new Shell({ fs: fs }).use(tesseractCommands()).use(ocrmypdfCommands());
try {
  const text = await shell.exec('tesseract /scan.png stdout');
  assert.equal(text.exitCode, 0, text.stderr);
  assert.match(text.stdout, /HELLO WORLD/);
  const pdf = await shell.exec('ocrmypdf /scan.pdf /searchable.pdf --sidecar /text.txt');
  assert.equal(pdf.exitCode, 0, pdf.stderr);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/text.txt')), /HELLO WORLD/);
  assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/searchable.pdf')).subarray(0, 5)), '%PDF-');
} finally {
  await shell.dispose();
}
console.log('Bundled OCR image and PDF commands passed.');
