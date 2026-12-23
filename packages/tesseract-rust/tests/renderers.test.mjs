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

test('standalone and combined PAGE output identifies the active engine without changing text or geometry', async () => {
  const version = parseTesseract(['--version']).trim().slice('tesseract '.length);
  // Creator format: Tesseract 5.5.2 src/api/pagerenderer.cpp:650–651.
  // Text and geometry recorded from english.png at 300 DPI.
  for (const configs of [['page'], ['alto', 'page', 'txt', 'tsv']]) {
    const result = await recognize(image, { dpi: 300, config: configs.map(name => tesseractConfigs[name]) });
    const artifacts = Object.fromEntries(result.artifacts.map(item => [item.extension, new TextDecoder().decode(item.data)]));
    const page = artifacts['page.xml'];
    assert.equal(page.split('<Creator>')[1].split('</Creator>')[0], `Tesseract - ${version}`);
    assert.equal(result.text, 'HELLO WORLD 12345\n');
    assert.deepEqual(page.split('<Unicode>').slice(1).map(text => text.split('</Unicode>')[0]), [
      'HELLO WORLD 12345', 'HELLO WORLD 12345',
    ]);
    assert.deepEqual(page.split('<Coords points="').slice(1).map(coords => coords.split('"')[0]), [
      '195,79 1005,79 1005,137 195,137',
      '195,80 378,79 431,79 591,79 911,79 1005,80 1005,137 911,137 591,137 431,137 378,137 195,136',
    ]);
    assert.ok(page.includes('<Baseline points="195,136 1005,136"/>'));
    assert.ok(page.includes('imageWidth="1200" imageHeight="220"'));
    if (configs.includes('txt')) assert.equal(artifacts.txt, result.text);
    if (configs.includes('tsv')) assert.equal(artifacts.tsv, result.tsv);
  }
});
