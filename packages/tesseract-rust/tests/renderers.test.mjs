import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseTesseract, recognize, tesseractConfigs } from '../dist/index.js';

const image = await readFile(new URL('./fixtures/english.png', import.meta.url));

test('Tesseract accepts combined renderer configs and caller-owned config files', () => {
  const request = parseTesseract(['scan.png', 'result', 'pdf', 'txt', 'tsv', 'settings']);
  assert.deepEqual(request.configFiles, ['pdf', 'txt', 'tsv', 'settings']);
  assert.equal(request.outputBase, 'result');
});

test('renders searchable PDF, XML, training boxes and processed image alongside text', async () => {
  for (const [config, extension, marker] of [
    ['pdf', 'pdf', '%PDF-'], ['alto', 'xml', '<alto '], ['page', 'page.xml', '<PcGts '],
    ['makebox', 'box', 'H '], ['lstmbox', 'box', 'H '], ['wordstrbox', 'box', 'WordStr '],
    ['unlv', 'unlv', 'HELLO WORLD'], ['get.images', 'processed.tif', 'II'],
  ]) {
    const result = await recognize(image, { config: [config, 'txt', 'tsv'].map(name => tesseractConfigs[name]) });
    assert.match(result.text, /HELLO WORLD/);
    const artifacts = Object.fromEntries(result.artifacts.map(item => [item.extension, item.data]));
    assert.ok(new TextDecoder().decode(artifacts[extension]).includes(marker), config);
    assert.match(new TextDecoder().decode(artifacts.txt), /HELLO WORLD/);
    assert.match(new TextDecoder().decode(artifacts.tsv), /HELLO/);
  }
});

test('renderer configs share output limits and never enable native file access', async () => {
  await assert.rejects(recognize(image, { config: ['pdf', 'txt'].map(name => tesseractConfigs[name]), limits: { maxOutputBytes: 100 } }), /output byte limit/);
  await assert.rejects(recognize(image, { config: ['debug_file /denied'] }), /configuration/);
});
