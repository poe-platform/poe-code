import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { readTesseractImages } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/english.png', import.meta.url));

test('list readers receive one cumulative input budget and preserve direct images', async () => {
  const list = new TextEncoder().encode('scan.png\r\nscan.png\r\n');
  const budgets = [];
  const images = await readTesseractImages(list, async (path, maxBytes) => {
    budgets.push(maxBytes);
    assert.equal(path, 'scan.png');
    return image;
  }, list.length + 2 * image.length);
  assert.deepEqual(images, [image, image]);
  assert.deepEqual(budgets, [2 * image.length, image.length]);
  assert.equal(await readTesseractImages(image, async () => assert.fail('images must not trigger file reads')), image);
  await assert.rejects(readTesseractImages(list, async () => image, list.length + image.length), /input byte limit/);
});

test('CLI stdin image lists resolve filenames from cwd and emit no successful prefix on failure', () => {
  for (const [list, succeeds] of [
    ['tests/fixtures/english.png\ntests/fixtures/second-page.png\n', true],
    ['tests/fixtures/english.png\nmissing.png\n', false],
  ]) {
    const result = spawnSync(process.execPath, ['dist/tesseract-cli.js', 'stdin', 'stdout'], {
      cwd: new URL('../', import.meta.url), input: list, encoding: 'utf8',
    });
    assert.equal(result.status, succeeds ? 0 : 1, result.stderr);
    if (succeeds) assert.equal(result.stdout, 'HELLO WORLD 12345\n\fSECOND PAGE 67890\n');
    else assert.equal(result.stdout, '');
  }
});
