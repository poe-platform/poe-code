import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseOcrmypdf, recognizePdf } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
const english = await readFile(new URL('../assets/eng.traineddata', import.meta.url));

test('PDF parser retains language composition, layout, engine and all config files', () => {
  const request = parseOcrmypdf(['-l', 'eng+second', '-l', 'eng', '--tessdata-dir', '/models', '--tesseract-pagesegmode=6', '--tesseract-oem', '3', '--tesseract-config', 'digits', '--tesseract-config=spacing', 'in.pdf', 'out.pdf']);
  assert.equal(request.language, 'eng+second');
  assert.equal(request.modelPath, '/models/eng.traineddata');
  assert.equal(request.psm, 6);
  assert.equal(request.oem, 3);
  assert.deepEqual(request.configFiles, ['digits', 'spacing']);
});

test('PDF OCR applies configuration and explicitly supplied languages together', async () => {
  const result = await recognizePdf(image, {
    language: 'eng+second', sublanguages: { second: english }, psm: 6, oem: 3,
    config: ['tessedit_char_whitelist 0123456789'], outputType: 'pdf',
  });
  assert.equal(result.text.trim(), '12345');
  assert.equal(Buffer.from(result.pdf).subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(recognizePdf(image, { language: 'eng+second' }), /Missing OCR/);
  await assert.rejects(recognizePdf(image, { config: ['debug_file /denied'] }), /configuration/);
  for (const oem of [-1, 0.5, 4, NaN]) await assert.rejects(recognizePdf(image, { oem }), /oem/);
});
