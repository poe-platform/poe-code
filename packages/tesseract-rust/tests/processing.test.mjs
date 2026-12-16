import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseOcrmypdf, recognizePdf } from '../dist/index.js';

test('PDF processing options survive the native parser and JavaScript API', async () => {
  const request = parseOcrmypdf(['--redo-ocr', '--pages=1', '--rotate-pages', '--rotate-pages-threshold=1000', '--clean', '--output-type=pdf', 'in.pdf', 'out.pdf']);
  assert.equal(request.redoOcr, true);
  assert.equal(request.pages, '1');
  assert.equal(request.rotatePages, true);
  assert.equal(request.rotatePagesThreshold, 1000);
  assert.equal(request.clean, true);
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  const result = await recognizePdf(input, request);
  assert.match(result.text, /HELLO WORLD/);
  const skipped = await recognizePdf(result.pdf, { pages: '2', outputType: 'pdf' });
  assert.equal(skipped.text, '[OCR skipped on page(s) 1]');
  await assert.rejects(recognizePdf(input, { redoOcr: true, cleanFinal: true }), /cannot be combined/);
});
