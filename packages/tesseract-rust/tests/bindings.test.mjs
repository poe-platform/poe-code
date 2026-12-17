import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { recognize, recognizePdf } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/english.png', import.meta.url));

test('JavaScript invokes Rust OCR and returns layout', async () => {
  const result = await recognize(image);
  assert.match(result.text, /HELLO WORLD/);
  assert.match(result.tsv, /HELLO/);
  assert.match(result.hocr, /ocrx_word/);
});

test('JavaScript can supply model bytes', async () => {
  const model = await readFile(new URL('../assets/eng.traineddata', import.meta.url));
  const result = await recognize(image, { language: 'eng', model });
  assert.match(result.text, /HELLO WORLD/);
});

test('aborted OCR does not start', async () => {
  const reason = new Error('stop OCR');
  await assert.rejects(recognize(image, { signal: AbortSignal.abort(reason) }), error => error === reason);
});

test('cancellation drains native work and preserves the abort reason', async () => {
  const controller = new AbortController();
  const reason = new Error('stop active OCR');
  const pending = recognize(image, { signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

test('unconfigured languages and invalid limits fail clearly', async () => {
  await assert.rejects(recognize(image, { language: 'kor' }), /model/i);
  await assert.rejects(recognize(image, { limits: { maxPixels: 1 } }), /pixel/i);
});

test('JavaScript rejects numeric limits before native integer coercion', async () => {
  for (const value of [-1, 0, 1.5, NaN, Infinity, 2 ** 32]) {
    await assert.rejects(recognize(image, { limits: { maxInputBytes: value } }), /positive integer/i);
  }
  await assert.rejects(recognize(image, { dpi: 300.5 }), /positive integer/i);
});

test('JavaScript can turn a scanned PDF into searchable bytes', async () => {
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  const result = await recognizePdf(input);
  assert.match(result.text, /HELLO WORLD/);
  assert.equal(result.pages, 1);
  assert.equal(new TextDecoder().decode(result.pdf.subarray(0, 5)), '%PDF-');
});

test('PDF rendering uses the pixel budget independently of compressed input size', async () => {
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  const result = await recognizePdf(input, { limits: { maxInputBytes: 1 << 20 } });
  assert.match(result.text, /HELLO WORLD/);
  await assert.rejects(recognizePdf(input, { limits: { maxInputBytes: input.length - 1 } }), /input byte limit/i);
  await assert.rejects(recognizePdf(input, { limits: { maxPixels: 1 } }), /pixel limit/i);
});

test('PDF sidecars and existing-text exit codes match OCRmyPDF', async () => {
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  const result = await recognizePdf(input, { outputType: 'pdf' });
  assert.equal(result.text, 'HELLO WORLD 12345\n');
  await assert.rejects(recognizePdf(result.pdf), error => error.exitCode === 6);
  const skipped = await recognizePdf(result.pdf, { skipText: true, outputType: 'pdf' });
  assert.equal(skipped.text, '[OCR skipped on page(s) 1]');
  await assert.rejects(recognizePdf(result.pdf, {
    skipText: true, outputType: 'none', limits: { maxOutputBytes: 1 },
  }), /text output limit/);
  const forced = await recognizePdf(result.pdf, { forceOcr: true, outputType: 'pdf' });
  assert.match(forced.text, /HELLO WORLD 12345/);
});

test('PDF/A modes produce archival output and default to PDF/A-2b', async () => {
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  for (const [outputType, part] of [[undefined, 2], ['pdfa-3', 3]]) {
    const result = await recognizePdf(input, { outputType });
    assert.match(result.text, /HELLO WORLD/);
    assert.ok(Buffer.from(result.pdf).includes(`<pdfaid:part>${part}</pdfaid:part>`));
  }
});

test('force OCR reads visible text from embedded symbolic TrueType fonts', async () => {
  const input = await readFile(new URL('../../safe-bash-rust/tests/fixtures/w3c-dummy.pdf', import.meta.url));
  const result = await recognizePdf(input, { forceOcr: true, outputType: 'pdf' });
  assert.equal(result.text.trim(), 'Dummy PDF file');
});

test('JavaScript recognizes every TIFF page and rejects cumulative pixel overflow', async () => {
  const input = await readFile(new URL('./fixtures/two-pages.tiff', import.meta.url));
  const result = await recognize(input);
  assert.equal(result.text, 'HELLO WORLD 12345\n\fSECOND PAGE 67890\n');
  assert.ok(result.tsv.includes('1\t2\t0\t0\t0\t0\t'));
  assert.ok(result.hocr.includes("id='page_2'"));
  await assert.rejects(recognize(input, { limits: { maxPixels: 1200 * 220 * 2 - 1 } }), /pixel limit/);
});

function withModelConfig(data, config) {
  const bytes = Buffer.from(config);
  const count = data.readUInt32LE(0);
  const header = 4 + count * 8;
  const result = Buffer.concat([data.subarray(0, header), bytes, data.subarray(header)]);
  for (let index = 0; index < count; index++) {
    const position = 4 + index * 8;
    const offset = result.readBigInt64LE(position);
    if (offset >= 0n) result.writeBigInt64LE(offset + BigInt(bytes.length), position);
  }
  result.writeBigInt64LE(BigInt(header), 4);
  return result;
}

test('sublanguages are explicit, bounded and available to both image and PDF OCR', async () => {
  const { modelSublanguages } = await import('../dist/index.js');
  const english = await readFile(new URL('../assets/eng.traineddata', import.meta.url));
  const model = withModelConfig(english, 'tessedit_load_sublangs child\n');
  const child = withModelConfig(english, 'tessedit_load_sublangs parent\n');
  assert.deepEqual(modelSublanguages(model), ['child']);
  await assert.rejects(recognize(image, { language: 'parent', model }), /sublanguage/);
  const options = { language: 'parent', model, sublanguages: { child } };
  assert.match((await recognize(image, options)).text, /HELLO WORLD/);
  const pdf = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  assert.match((await recognizePdf(pdf, options)).text, /HELLO WORLD/);
  await assert.rejects(recognize(image, { ...options, limits: { maxModelBytes: model.length } }), /model byte/);
  await assert.rejects(recognize(image, { ...options, sublanguages: { child: withModelConfig(english, 'debug_file /denied\n') } }), /configuration/);
});

test('PDF metadata crosses the JavaScript/native boundary', async () => {
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  const result = await recognizePdf(input, { outputType: 'pdf', title: 'Résumé 世界', author: 'Writer', subject: '', keywords: 'scan,doc' });
  const pdf = Buffer.from(result.pdf).toString('latin1').toLowerCase();
  assert.ok(pdf.includes('/title<feff005200e900730075006d00e900204e16754c>'));
  assert.ok(pdf.includes('/author<feff005700720069007400650072>'));
  assert.ok(pdf.includes('/subject<feff>'));
  assert.ok(pdf.includes('/keywords<feff007300630061006e002c0064006f0063>'));
  assert.match(result.text, /HELLO WORLD/);
});

test('image arrays retain document page numbering and aggregate input limits', async () => {
  const second = await readFile(new URL('./fixtures/second-page.png', import.meta.url));
  const result = await recognize([image, second]);
  assert.equal(result.text, 'HELLO WORLD 12345\n\fSECOND PAGE 67890\n');
  assert.equal(result.tsv.split('level\tpage_num').length, 2);
  assert.match(result.tsv, /1\t2\t0\t0\t0\t0\t/);
  assert.match(result.hocr, /id='page_2'/);
  await assert.rejects(recognize([image, second], { limits: { maxInputBytes: image.length + second.length - 1 } }), /input byte limit/);
  await assert.rejects(recognize([]), /empty/);
});
