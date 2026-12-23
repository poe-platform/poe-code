import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseTesseract, recognize, tesseractConfigs } from '../dist/index.js';

const image = await readFile(new URL('fixtures/english.png', import.meta.url));

test('combined alto page CLI options preserve the named input across the native binding', async () => {
  const request = parseTesseract(['scan.png', 'result', '--dpi', '300', 'alto', 'page']);
  const result = await recognize(image, {
    inputName: request.input,
    dpi: request.dpi,
    config: request.configFiles.map(name => tesseractConfigs[name]),
  });
  assert.deepEqual(result.artifacts.map(item => item.extension), ['xml', 'page.xml']);
  const [alto, page] = result.artifacts.map(item => new TextDecoder().decode(item.data));
  assert.ok(alto.includes('<fileName>scan.png</fileName>'), alto);
  assert.ok(page.includes('<PcGts '));
  assert.ok(page.includes('HELLO WORLD 12345'));
});
