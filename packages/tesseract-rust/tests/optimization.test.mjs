import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseOcrmypdf, recognizePdf } from '../dist/index.js';

test('image quality controls survive native parsing and the public SDK', async () => {
  const request = parseOcrmypdf(['--optimize=3', '--jpg-quality=45', '--png-quality=100', '--jbig2-threshold=0.8', '--jbig2-page-group-size=10', '--pages=2', '--output-type=pdf', 'in.pdf', 'out.pdf']);
  assert.equal(request.jpegQuality, 45);
  assert.equal(request.pngQuality, 100);
  assert.equal(request.jbig2Threshold, Math.fround(0.8));
  assert.equal(request.jbig2PageGroupSize, 10);
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  const result = await recognizePdf(input, request);
  assert.equal(result.pages, 1);
  assert.equal(result.text, '[OCR skipped on page(s) 1]');
  assert.equal(Buffer.from(result.pdf.subarray(0, 5)).toString(), '%PDF-');
});

test('quality validation precedes native integer coercion and unsupported JBIG2 reads no PDF', async () => {
  const input = new Uint8Array();
  for (const name of ['jpegQuality', 'pngQuality']) {
    for (const value of [-1, 101, 1.5, NaN, Infinity, 2 ** 32]) {
      await assert.rejects(recognizePdf(input, { [name]: value }), new RegExp(name));
    }
  }
  await assert.rejects(recognizePdf(input, { jbig2Threshold: NaN }), /jbig2Threshold/);
  await assert.rejects(recognizePdf(input, { jbig2PageGroupSize: 1.5 }), /jbig2PageGroupSize/);
  await assert.rejects(recognizePdf(input, { jbig2Lossy: true }), /JBIG2 encoding is unavailable/);
  assert.throws(() => parseOcrmypdf(['--jbig2-lossy', 'missing.pdf', 'out.pdf']), /JBIG2 encoding is unavailable/);
  const request = parseOcrmypdf(['--optimize=0', '--jbig2-lossy', 'in.pdf', 'out.pdf']);
  assert.equal(request.optimize, 0);
  assert.equal(request.jbig2Lossy, true);
});
