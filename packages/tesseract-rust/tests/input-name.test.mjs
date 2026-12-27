import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { recognize, readTesseractImages } from '../dist/index.js';

const image = await readFile(new URL('fixtures/english.png', import.meta.url));

test('list names follow source images through TIFF expansion and retain output limits', async () => {
  const tiff = await readFile(new URL('fixtures/two-pages.tiff', import.meta.url));
  const inputNames = [];
  const images = await readTesseractImages(Buffer.from('first & scan.png\n./two\'s.tiff\nfirst & scan.png\n'), async name => {
    inputNames.push(name);
    return name.endsWith('.tiff') ? tiff : image;
  });
  const options = { inputName: 'pages.txt', inputNames, psm: 6, dpi: 150, config: ['tessedit_create_hocr 1'] };
  const result = await recognize(images, options);
  assert.equal(result.text, 'HELLO WORLD 12345\n\fHELLO WORLD 12345\n\fSECOND PAGE 67890\n\fHELLO WORLD 12345\n');
  const expected = ['first &amp; scan.png', './two&#39;s.tiff', './two&#39;s.tiff', 'first &amp; scan.png'];
  for (const hocr of [result.hocr, Buffer.from(result.artifacts[0].data).toString()]) {
    assert.deepEqual([...hocr.matchAll(/image "([^"]*)";/g)].map(match => match[1]), expected);
    assert.deepEqual([...hocr.matchAll(/ppageno (\d+);/g)].map(match => Number(match[1])), [0, 1, 2, 3]);
  }
  const bytes = Buffer.byteLength(result.text) + Buffer.byteLength(result.tsv) + Buffer.byteLength(result.hocr) + Buffer.byteLength(result.diagnostics) + result.artifacts.reduce((sum, item) => sum + item.data.length, 0);
  await recognize(images, { ...options, limits: { maxOutputBytes: bytes } });
  await assert.rejects(recognize(images, { ...options, limits: { maxOutputBytes: bytes - 1 } }), /output byte limit exceeded/);
  await assert.rejects(recognize(images, { ...options, inputNames: ['only one'] }), /input names must match/);
});

test('input names are escaped by hOCR without changing TXT or TSV', async () => {
  const config = ['tessedit_create_hocr 1\ntessedit_create_txt 1\ntessedit_create_tsv 1'];
  const unnamed = await recognize(image, { config });
  const named = await recognize(image, { config, inputName: './scán & <copy> "one" \'two\'.png' });
  assert.ok(named.hocr.includes('image "./scán &amp; &lt;copy&gt; &quot;one&quot; &#39;two&#39;.png";'), named.hocr);
  assert.equal(named.text, unnamed.text);
  assert.equal(named.tsv, unnamed.tsv);
  for (const extension of ['txt', 'tsv']) {
    assert.deepEqual(named.artifacts.find(item => item.extension === extension), unnamed.artifacts.find(item => item.extension === extension));
  }
  const bytes = Buffer.byteLength(named.text) + Buffer.byteLength(named.tsv) + Buffer.byteLength(named.hocr) + Buffer.byteLength(named.diagnostics) + named.artifacts.reduce((sum, item) => sum + item.data.length, 0);
  await recognize(image, { config, inputName: './scán & <copy> "one" \'two\'.png', limits: { maxOutputBytes: bytes } });
  await assert.rejects(recognize(image, { config, inputName: './scán & <copy> "one" \'two\'.png', limits: { maxOutputBytes: bytes - 1 } }), /output byte limit exceeded/);
});
