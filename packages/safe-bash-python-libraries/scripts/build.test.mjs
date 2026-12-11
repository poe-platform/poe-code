import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { pythonDocx, lxml, openpyxl, baseline } from '../dist/index.js';

test('selections contain pinned wheels and share dependency loaders', async () => {
  assert.equal(pythonDocx.lxml, lxml.lxml);
  assert.ok(baseline.includes(openpyxl));
  assert.deepEqual(Object.keys(pythonDocx).sort(), ['lxml', 'python-docx', 'typing-extensions']);
  const asset = await pythonDocx['python-docx']();
  assert.equal(asset.file, 'python_docx-1.2.0-py3-none-any.whl');
  assert.deepEqual([...asset.bytes.subarray(0, 4)], [80, 75, 3, 4]);
});

test('selecting openpyxl excludes unselected native wheel payloads', async () => {
  const result = await build({ stdin: { contents: "export { openpyxl } from './dist/index.js'", resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
    bundle: true, write: false, format: 'esm', platform: 'browser', metafile: true });
  const retained = Object.values(result.metafile.outputs).flatMap(output => Object.entries(output.inputs).filter(([, info]) => info.bytesInOutput > 0).map(([name]) => name));
  assert.ok(retained.some(name => name.endsWith('/sources/openpyxl.js')));
  assert.ok(!retained.some(name => name.endsWith('/sources/lxml.js') || name.endsWith('/sources/pillow.js')));
});
