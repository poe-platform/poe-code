import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';

const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));

test('hOCR writes a complete CLI document to stdout or the virtual output file', async () => {
  for (const outputBase of ['stdout', 'result']) {
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = '', stderr = '';
      const result = await createTesseractCommand().execute({
        command: 'tesseract', args: ['stdin', outputBase, 'hocr'], fs, cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(image),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const document = outputBase === 'stdout' ? stdout : new TextDecoder().decode(await readFuseFile(fs, '/result.hocr'));
      assert.ok(document.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html PUBLIC '));
      assert.ok(document.includes("<meta name='ocr-system' content='tesseract 5.5.2' />"));
      assert.ok(document.includes("<meta name='ocr-capabilities' content='ocr_page ocr_carea ocr_par ocr_line ocrx_word ocrp_dir ocrp_lang ocrp_wconf'/>"));
      assert.ok(document.includes('HELLO'));
      assert.ok(document.endsWith(' </body>\n</html>\n'));
      await assert.rejects(statFusePath(fs, '/stdout.hocr'));
      await assert.rejects(statFusePath(fs, '/result.txt'));
      if (outputBase === 'result') assert.equal(stdout, '');
    } finally { await fs.destroy(); }
  }
});

test('hOCR output limit failures emit neither a partial document nor an output file', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let stdout = '', stderr = '';
    const result = await createTesseractCommand({ limits: { maxOutputBytes: 100 } }).execute({
      command: 'tesseract', args: ['stdin', 'result', 'hocr'], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(image),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes('output byte limit exceeded'), stderr);
    assert.equal(stdout, '');
    await assert.rejects(statFusePath(fs, '/result.hocr'));
  } finally { await fs.destroy(); }
});
