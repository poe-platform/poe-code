import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { recognize } from '../dist/index.js';

const image = await readFile(new URL('fixtures/english.png', import.meta.url));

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
