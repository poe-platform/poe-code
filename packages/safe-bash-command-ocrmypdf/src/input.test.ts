import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createOcrmypdfCommand } from './index.js';

const scan = await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url));
const digital = await readFile(new URL('./fixtures/digital.pdf', import.meta.url));
// Recorded with OCRmyPDF 16.10.4, pikepdf 9.11.0 and Tesseract 5.3.4:
// stdin and ./stdin always OCR the scan; only - consumes the digital PDF stream.
const scanText = 'HELLO WORLD 12345\n';
const skippedText = '[OCR skipped on page(s) 1]';
const flags = ['--skip-text', '--optimize=0', '--no-progress-bar', '--output-type', 'pdf'];

for (const input of ['stdin', './stdin', '/work/stdin', '-']) {
  for (const streamed of [false, true]) {
    test(`${input} with ${streamed ? 'a different PDF' : 'empty'} stdin reads the selected input`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, '/work');
        await writeFuseFile(fs, '/work/stdin', scan);
        let stderr = '';
        const result = await createOcrmypdfCommand().execute({
          command: 'ocrmypdf', args: [...flags, input, 'out.pdf', '--sidecar', 'out.txt'],
          fs, cwd: '/work', env: {}, signal: new AbortController().signal,
          stdin: toByteSource(streamed ? digital : ''),
          stdout: { async write() { assert.fail('output should go to virtual files'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, input === '-' && !streamed ? 2 : 0, stderr);
        if (result.exitCode === 0) {
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/out.txt')), input === '-' ? skippedText : scanText);
          assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/work/out.pdf')).subarray(0, 5)), '%PDF-');
        } else {
          await assert.rejects(statFusePath(fs, '/work/out.pdf'));
          await assert.rejects(statFusePath(fs, '/work/out.txt'));
        }
        assert.deepEqual(await readFuseFile(fs, '/work/stdin'), new Uint8Array(scan));
      } finally { await fs.destroy(); }
    });
  }
}

test('missing literal stdin reports a missing file even with a valid PDF stream', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    let stderr = '';
    const result = await createOcrmypdfCommand().execute({
      command: 'ocrmypdf', args: [...flags, 'stdin', 'out.pdf', '--sidecar', 'out.txt'],
      fs, cwd: '/work', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(digital),
      stdout: { async write() { assert.fail('missing input must not produce output'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 2, stderr);
    assert.match(stderr, /ENOENT/);
    assert.match(stderr, /\/work\/stdin/);
    await assert.rejects(statFusePath(fs, '/work/out.pdf'));
    await assert.rejects(statFusePath(fs, '/work/out.txt'));
  } finally { await fs.destroy(); }
});

for (const pdfStdout of [false, true]) {
  test(`dash input preserves ${pdfStdout ? 'PDF' : 'sidecar'} stdout`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = '', stderr = '';
      const result = await createOcrmypdfCommand().execute({
        command: 'ocrmypdf', args: [...flags, '-', pdfStdout ? '-' : 'out.pdf', '--sidecar', pdfStdout ? 'out.txt' : '-'],
        fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: toByteSource(digital),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      if (pdfStdout) {
        assert.ok(stdout.startsWith('%PDF-'));
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.txt')), skippedText);
      } else {
        assert.equal(stdout, skippedText);
        assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/out.pdf')).subarray(0, 5)), '%PDF-');
      }
    } finally { await fs.destroy(); }
  });
}
