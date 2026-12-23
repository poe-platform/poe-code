import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  assert.equal(result.diagnostics, 'Estimating resolution as 720\n');
  const explicit = await recognize(image, { dpi: 150 });
  assert.ok(explicit.hocr.includes('scan_res 150 150'));
  assert.equal(explicit.text, result.text);
  assert.equal(explicit.diagnostics, '');
  await assert.rejects(recognize(image, { dpi: 0 }), /positive integer/);
});

test('concurrent recognition keeps automatic resolution diagnostics per invocation', async () => {
  const dpis = [undefined, 300, undefined, 150];
  const results = await Promise.all(dpis.map(dpi => recognize(image, { dpi })));
  for (const [index, result] of results.entries()) {
    assert.equal(result.text, 'HELLO WORLD 12345\n');
    assert.equal(result.diagnostics, dpis[index] ? '' : 'Estimating resolution as 720\n');
  }
});

test('automatic resolution never writes to process stderr', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { readFile } from 'node:fs/promises';
    import { recognize } from './dist/index.js';
    const result = await recognize(await readFile('./tests/fixtures/english.png'));
    process.stdout.write(result.diagnostics);
  `], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, 'Estimating resolution as 720\n');
  assert.equal(child.stderr, '');
});
