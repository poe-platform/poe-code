import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { unzipSync } from 'fflate';
import { fileURLToPath } from 'node:url';
import { pythonDocx, lxml, openpyxl, baseline } from '../dist/index.js';

const pins = JSON.parse(await readFile(new URL('../wheels.json', import.meta.url), 'utf8'));

for (const native of [true, false]) {
  test(`wheel loaders preserve pinned bytes using the ${native ? 'native decoder' : 'fallback'}`, async t => {
    const descriptor = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
    const decode = Uint8Array.fromBase64 ?? (source => new Uint8Array(Buffer.from(source, 'base64')));
    let decoded = 0;
    Object.defineProperty(Uint8Array, 'fromBase64', {
      configurable: true,
      value: native ? source => { decoded++; return decode(source); } : undefined,
    });
    t.after(() => {
      if (descriptor) Object.defineProperty(Uint8Array, 'fromBase64', descriptor);
      else delete Uint8Array.fromBase64;
    });
    t.mock.method(Uint8Array, 'from', () => assert.fail('Wheel decoding must not allocate through an iterable'));
    const atob = t.mock.method(globalThis, 'atob');
    const loaders = Object.assign({}, ...baseline);
    for (const [name, pin] of Object.entries(pins)) {
      const selection = (await import(`../dist/${name}.js`)).default;
      assert.equal(selection[name], loaders[name]);
      const asset = await selection[name]();
      assert.equal(asset.file, pin.file);
      assert.ok(asset.bytes instanceof Uint8Array);
      assert.equal(createHash('sha256').update(asset.bytes).digest('hex'), pin.sha256);
    }
    const first = await loaders['typing-extensions']();
    first.bytes.fill(0);
    const second = await loaders['typing-extensions']();
    assert.notEqual(first.bytes.buffer, second.bytes.buffer);
    assert.equal(createHash('sha256').update(second.bytes).digest('hex'), pins['typing-extensions'].sha256);
    const loads = Object.keys(pins).length + 2;
    assert.equal(decoded, native ? loads : 0);
    assert.equal(atob.mock.callCount(), native ? 0 : loads);
  });
}

test('selections contain pinned wheels and share dependency loaders', async () => {
  assert.equal(pythonDocx.lxml, lxml.lxml);
  assert.ok(baseline.includes(openpyxl));
  assert.deepEqual(Object.keys(pythonDocx).sort(), ['lxml', 'python-docx', 'typing-extensions']);
  const asset = await pythonDocx['python-docx']();
  assert.equal(asset.file, 'python_docx-1.2.0-py3-none-any.whl');
  assert.deepEqual([...asset.bytes.subarray(0, 4)], [80, 75, 3, 4]);
});

test('Office encryption includes the complete offline native dependency closure', async () => {
  const { msoffcryptoTool } = await import('../dist/index.js');
  assert.ok(msoffcryptoTool, 'Office encryption wheel selection is available');
  assert.deepEqual(Object.keys(msoffcryptoTool).sort(), ['cffi', 'cryptography', 'msoffcrypto-tool', 'olefile', 'pycparser', 'six']);
  const loaders = Object.assign({}, ...baseline);
  for (const [name, load] of Object.entries(msoffcryptoTool)) assert.equal(load, loaders[name]);
});

test('rebuilt Pillow retains valid wheel records and native codec notices', async () => {
  const { default: pillow } = await import('../dist/pillow.js');
  const { bytes } = await pillow.pillow();
  const files = unzipSync(bytes);
  const directory = 'pillow-12.2.0.dist-info/';
  const record = new TextDecoder().decode(files[`${directory}RECORD`]).trim().split('\n');
  assert.equal(record.length, Object.keys(files).length);
  for (const line of record) {
    const [path, digest, size] = line.trim().split(',');
    assert.ok(files[path], path);
    if (path === `${directory}RECORD`) continue;
    assert.equal(digest, `sha256=${createHash('sha256').update(files[path]).digest('base64url')}`, path);
    assert.equal(Number(size), files[path].length, path);
  }
  const notices = await readFile(new URL('../dist/LICENSES.txt', import.meta.url), 'utf8');
  for (const name of ['libtiff', 'zlib', 'libwebp', 'libpng', 'libjpeg', 'freetype']) {
    assert.ok(files[`${directory}licenses/LICENSE.${name}`], name);
    assert.ok(notices.includes(`licenses/LICENSE.${name}`), name);
  }
});

test('selecting openpyxl excludes unselected native wheel payloads', async () => {
  const result = await build({ stdin: { contents: "export { openpyxl } from './dist/index.js'", resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
    bundle: true, write: false, format: 'esm', platform: 'browser', metafile: true });
  const retained = Object.values(result.metafile.outputs).flatMap(output => Object.entries(output.inputs).filter(([, info]) => info.bytesInOutput > 0).map(([name]) => name));
  assert.ok(retained.some(name => name.endsWith('/sources/openpyxl.js')));
  assert.ok(!retained.some(name => name.endsWith('/sources/lxml.js') || name.endsWith('/sources/pillow.js')));
});
