import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parseTesseract, recognize, recognizePdf } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/english.png', import.meta.url));
const english = await readFile(new URL('../assets/eng.traineddata', import.meta.url));

test('parser keeps the model directory separate from a script or composite language', () => {
  const request = parseTesseract(['in.png', 'stdout', '-l', 'script/Latin+eng', '--tessdata-dir', '/models']);
  assert.equal(request.modelPath, '/models/script/Latin.traineddata');
  assert.equal(request.tessdataDir, '/models');
  assert.deepEqual(parseTesseract(['--list-langs', '--tessdata-dir', '/models']), { listLanguages: true, tessdataDir: '/models' });
  assert.equal(parseTesseract(['in.png', 'stdout', '--psm', '0']).language, 'osd');
  assert.equal(parseTesseract(['in.png', 'result', '--psm', '0']).output, 'result.osd');
  assert.equal(parseTesseract(['in.png', 'result', '--psm', '2']).output, undefined);
});

test('SDK composes script models and separates layout analysis from OCR', async () => {
  const result = await recognize(image, { language: 'script/Latin+eng', model: english, sublanguages: { eng: english } });
  assert.match(result.text, /HELLO WORLD/);
  const layout = await recognize(image, { psm: 2 });
  assert.equal(layout.text, '');
  assert.deepEqual(layout.artifacts, []);
  assert.match(layout.diagnostics, /Orientation: 0/);
  const osd = await recognize(await readFile(new URL('./fixtures/orientation.png', import.meta.url)), { psm: 0 });
  assert.match(osd.text, /Orientation in degrees: 0\nRotate: 0/);
  assert.equal(osd.artifacts[0].extension, 'osd');
  for (const psm of [-1, 0.5, 14, NaN]) await assert.rejects(recognize(image, { psm }), /psm/);
});

test('SDK composes an injected primary model with bundled English', async () => {
  const result = await recognize(image, { language: 'script/Latin+eng', model: english });
  assert.match(result.text, /HELLO WORLD/);
  const pdf = await recognizePdf(image, { language: 'script/Latin+eng', model: english, imageDpi: 300, outputType: 'pdf' });
  assert.match(pdf.text, /HELLO WORLD/);
  assert.equal(pdf.pages, 1);
});

test('standalone CLI discovers directory models and supports layout-only stdin', () => {
  const cli = new URL('../dist/tesseract-cli.js', import.meta.url);
  const list = spawnSync(process.execPath, [cli.pathname, '--list-langs', '--tessdata-dir', new URL('../assets', import.meta.url).pathname], { encoding:'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout, 'List of available languages (2):\neng\nosd\n');
  const layout = spawnSync(process.execPath, [cli.pathname, 'stdin', 'stdout', '--psm', '2'], { input:image, encoding:'utf8' });
  assert.equal(layout.status, 0, layout.stderr);
  assert.equal(layout.stdout, '');
  assert.match(layout.stderr, /Orientation: 0/);
});
