import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';

const first = 'HELLO WORLD\nINVOICE 12345\nTOTAL 67890\n';
const second = 'SECOND PAGE\nORDER 24680\nREADY TO SHIP\n';

for (const [fixture, expected, pages] of [
  ['big-single', first, 1],
  ['big-multi', `${first}\f${second}`, 2],
  ['big-multi-be', `${first}\f${second}`, 2],
  ['classic-multi-be', `${first}\f${second}`, 2],
] as const) {
  for (const route of ['file', 'stdin', 'list']) {
    test(`${fixture} preserves all pages through ${route}`, async () => {
      const bytes = gunzipSync(await readFile(new URL(`../../tesseract-rust/tests/fixtures/${fixture}.tif.gz`, import.meta.url)));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/scan.tif', bytes);
        await writeFuseFile(fs, '/list.txt', new TextEncoder().encode('scan.tif\n'));
        let stderr = '';
        const result = await createTesseractCommand().execute({
          command: 'tesseract', args: [route === 'file' ? 'scan.tif' : route === 'list' ? 'list.txt' : 'stdin', 'result', '--psm', '6', 'txt', 'tsv', 'hocr', 'pdf'],
          fs, cwd: '/', env: {}, signal: new AbortController().signal,
          stdin: toByteSource(route === 'stdin' ? bytes : ''),
          stdout: { async write() { assert.fail('expected virtual output files'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result.txt')), expected);
        const tsv = new TextDecoder().decode(await readFuseFile(fs, '/result.tsv'));
        const hocr = new TextDecoder().decode(await readFuseFile(fs, '/result.hocr'));
        assert.equal(hocr.match(/class='ocr_page'/g)?.length, pages);
        for (let page = 1; page <= pages; page++) {
          assert.ok(tsv.includes(`1\t${page}\t0\t0\t0\t0\t`));
          assert.ok(hocr.includes(`id='page_${page}'`));
        }
        assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/result.pdf')).subarray(0, 5)), '%PDF-');
      } finally { await fs.destroy(); }
    });
  }
}
