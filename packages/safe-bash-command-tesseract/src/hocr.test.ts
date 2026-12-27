import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { resolvePath } from 'safe-bash-contracts/path';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createTesseractCommand } from './index.js';

const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));

for (const input of ['pages.txt', 'stdin']) {
  for (const outputBase of ['stdout', 'result']) {
    test(`hOCR keeps each list filename from ${input} to ${outputBase}`, async () => {
      const second = await readFile(new URL('../../tesseract-rust/tests/fixtures/second-page.png', import.meta.url));
      const tiff = await readFile(new URL('../../tesseract-rust/tests/fixtures/two-pages.tiff', import.meta.url));
      const names = ['first scan.png', './second&scan.png', "scan's.tiff", 'first scan.png'];
      const escaped = ['first scan.png', './second&amp;scan.png', 'scan&#39;s.tiff', 'scan&#39;s.tiff', 'first scan.png'];
      const list = names.join('\r\n') + '\r\n';
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/first scan.png', image);
        await writeFuseFile(fs, '/second&scan.png', second);
        await writeFuseFile(fs, "/scan's.tiff", tiff);
        await writeFuseFile(fs, '/pages.txt', new TextEncoder().encode(list));
        let stdout = '', stderr = '';
        const result = await createTesseractCommand().execute({
          command: 'tesseract', args: [input, outputBase, '--psm', '6', '--dpi', '150', 'hocr'], fs, cwd: '/', env: {},
          signal: new AbortController().signal, stdin: toByteSource(list),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, names.map((name, page) => `Page ${page} : ${name}\n`).join(''));
        const document = outputBase === 'stdout' ? stdout : new TextDecoder().decode(await readFuseFile(fs, '/result.hocr'));
        const pages = document.split("class='ocr_page'").slice(1);
        assert.equal(pages.length, escaped.length);
        for (const [page, body] of pages.entries()) {
          const title = body.slice(0, body.indexOf('>'));
          assert.ok(title.includes(`image "${escaped[page]}";`), title);
          assert.ok(title.includes(`ppageno ${page};`), title);
          assert.ok(body.includes(page === 1 || page === 3 ? 'SECOND' : 'HELLO'), body);
        }
        if (outputBase === 'result') assert.equal(stdout, '');
      } finally { await fs.destroy(); }
    });
  }
}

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
      assert.equal(stderr, 'Estimating resolution as 720\n');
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

test('named hOCR pages preserve the virtual operand, page number and DPI', async () => {
  const pages = await readFile(new URL('../../tesseract-rust/tests/fixtures/two-pages.tiff', import.meta.url));
  for (const [input, escaped, bytes, count, outputBase] of [
    ['scan.png', 'scan.png', image, 1, 'stdout'],
    ['./scan & copy.png', './scan &amp; copy.png', image, 1, 'result'],
    ['/scan & copy.tiff', '/scan &amp; copy.tiff', pages, 2, 'stdout'],
    ['./scan.tiff', './scan.tiff', pages, 2, 'result'],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, resolvePath('/', input), bytes);
      let stdout = '', stderr = '';
      const result = await createTesseractCommand().execute({
        command: 'tesseract', args: [input, outputBase, '--dpi', '150', 'hocr'], fs, cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(new Uint8Array()),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const document = outputBase === 'stdout' ? stdout : new TextDecoder().decode(await readFuseFile(fs, '/result.hocr'));
      const titles = document.split("class='ocr_page'").slice(1).map(page => page.slice(0, page.indexOf('>')));
      assert.equal(titles.length, count);
      for (const [page, title] of titles.entries()) {
        assert.ok(title.includes(`image "${escaped}";`), title);
        assert.ok(title.includes(`ppageno ${page};`), title);
        assert.ok(title.includes('scan_res 150 150'), title);
      }
      if (outputBase === 'result') assert.equal(stdout, '');
    } finally { await fs.destroy(); }
  }
});
