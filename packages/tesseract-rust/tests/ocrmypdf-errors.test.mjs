import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseOcrmypdf, recognizePdf } from '../dist/index.js';

// OCRmyPDF v16.10.4: argparse exits 2; exceptions.ExitCode defines
// bad_args=1, input_file=2, missing_dependency=3, invalid_config=9.
test('OCRmyPDF syntax errors and conflicting processing modes have distinct statuses', () => {
  for (const args of [[], ['--unknown'], ['--jobs=257', 'in.pdf', 'out.pdf']]) {
    assert.throws(() => parseOcrmypdf(args), error => error.exitCode === 2);
  }
  assert.throws(() => parseOcrmypdf(['--force-ocr', '--skip-text', 'in.pdf', 'out.pdf']), error => error.exitCode === 1);
  assert.match(parseOcrmypdf(['--help']), /Usage: ocrmypdf/);
  assert.equal(parseOcrmypdf(['--version']), '16.10.4+poe\n');
});

test('OCRmyPDF reports unavailable language models and invalid Tesseract configuration', async () => {
  const input = await readFile(new URL('./fixtures/scanned.pdf', import.meta.url));
  await assert.rejects(recognizePdf(input, { language: 'deu' }), error => error.exitCode === 3);
  await assert.rejects(recognizePdf(input, { config: ['unknown_parameter 1'] }), error => error.exitCode === 9);
  await assert.rejects(recognizePdf(new Uint8Array([1])), error => error.exitCode === 2);
});

test('standalone OCRmyPDF CLI preserves stdout and the documented failure statuses', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = new URL('../dist/ocrmypdf-cli.js', import.meta.url);
  const fixture = new URL('./fixtures/scanned.pdf', import.meta.url);
  for (const [args, status, diagnostic] of [
    [['--unknown'], 2, 'Unsupported ocrmypdf option'],
    [[`${fixture.pathname}/missing`, '-'], 5, 'ENOTDIR'],
    [[new URL('./fixtures/absent-input.pdf', import.meta.url).pathname, '-'], 2, 'ENOENT'],
    [[fixture.pathname, new URL('./fixtures/', import.meta.url).pathname], 5, 'EISDIR'],
  ]) {
    const result = spawnSync(process.execPath, [cli.pathname, ...args], { encoding: 'utf8' });
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});
