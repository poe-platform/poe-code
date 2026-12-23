import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseTesseract, recognize, tesseractConfigs } from '../dist/index.js';

const image = await readFile(new URL('fixtures/english.png', import.meta.url));

test('PAGE CLI operands survive the native binding, including combined ALTO output', async () => {
  for (const [name, escaped, configs] of [
    ['scan.png', 'scan.png', ['page']],
    ['label.png', 'label.png', ['page']],
    ['scan.png', 'scan.png', ['alto', 'page']],
    ['./scán & <copy> "one" \'two\'.png', './scán &amp; &lt;copy&gt; &quot;one&quot; &apos;two&apos;.png', ['alto', 'page']],
  ]) {
    const request = parseTesseract([name, 'result', '--dpi', '300', ...configs]);
    const result = await recognize(image, {
      inputName: request.input,
      dpi: request.dpi,
      config: request.configFiles.map(name => tesseractConfigs[name]),
    });
    assert.deepEqual(result.artifacts.map(item => item.extension), configs.map(name => name === 'page' ? 'page.xml' : 'xml'));
    const page = new TextDecoder().decode(result.artifacts.find(item => item.extension === 'page.xml').data);
    assert.ok(page.includes(`imageFilename="${escaped}"`), page);
    assert.ok(page.includes('HELLO WORLD 12345'));
  }
});
