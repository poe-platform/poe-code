import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseOcrmypdf, recognizePdf } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/english.png', import.meta.url));

test('image DPI reaches the native PDF pipeline through both public entry points', async () => {
  const request = parseOcrmypdf(['--image-dpi=300', 'scan.png', 'out.pdf']);
  assert.equal(request.imageDpi, 300);
  const result = await recognizePdf(image, { imageDpi: request.imageDpi, outputType: 'pdf' });
  assert.equal(result.pages, 1);
  assert.match(result.text, /HELLO WORLD/);
  assert.equal(Buffer.from(result.pdf.subarray(0, 5)).toString(), '%PDF-');
  const textOnly = await recognizePdf(image, { imageDpi: 300, outputType: 'none' });
  assert.equal(textOnly.pdf.length, 0);
  assert.equal(textOnly.text, result.text);
});

test('invalid image resolution is rejected before integer coercion and no resolution is an input error', async () => {
  for (const imageDpi of [0, -1, 1.5, NaN, Infinity, 5001, 2 ** 32]) {
    await assert.rejects(recognizePdf(image, { imageDpi }), /imageDpi/);
  }
  await assert.rejects(recognizePdf(image, { outputType: 'pdf' }), error => error.exitCode === 2 && error.message.includes('--image-dpi'));
});
