import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseTesseract, recognize } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/english.png', import.meta.url));

test('CLI and SDK leave absent DPI to image metadata and native estimation', async () => {
  const request = parseTesseract(['stdin', 'stdout']);
  assert.equal(request.dpi, undefined);
  assert.equal(parseTesseract(['stdin', 'stdout', '--dpi', '150']).dpi, 150);
  const result = await recognize(image);
  assert.ok(result.hocr.includes('scan_res 70 70'), result.hocr);
  assert.equal(result.text, 'HELLO WORLD 12345\n');
  const explicit = await recognize(image, { dpi: 150 });
  assert.ok(explicit.hocr.includes('scan_res 150 150'));
  assert.equal(explicit.text, result.text);
  await assert.rejects(recognize(image, { dpi: 0 }), /positive integer/);
});
