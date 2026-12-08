import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Shell, createMemoryFileSystem } from '@poe-platform/safe-bash';
import { tesseractCommands } from '@poe-platform/safe-bash/commands/tesseract';
import { ocrmypdfCommands } from '@poe-platform/safe-bash/commands/ocrmypdf';

const fs = createMemoryFileSystem();
await fs.writeFile('/scan.png', await readFile(new URL('./ocr-english.png', import.meta.url)));
await fs.writeFile('/scan.pdf', await readFile(new URL('./ocr-scanned.pdf', import.meta.url)));
const shell = new Shell({ fs: fs.fuse }).use(tesseractCommands()).use(ocrmypdfCommands());
try {
  const text = await shell.exec('tesseract /scan.png stdout');
  assert.equal(text.exitCode, 0, text.stderr);
  assert.match(text.stdout, /HELLO WORLD/);
  const pdf = await shell.exec('ocrmypdf /scan.pdf /searchable.pdf --sidecar /text.txt');
  assert.equal(pdf.exitCode, 0, pdf.stderr);
  assert.match(new TextDecoder().decode(await fs.readFile('/text.txt')), /HELLO WORLD/);
  assert.equal(new TextDecoder().decode((await fs.readFile('/searchable.pdf')).subarray(0, 5)), '%PDF-');
} finally {
  await shell.dispose();
}
console.log('Bundled OCR image and PDF commands passed.');
