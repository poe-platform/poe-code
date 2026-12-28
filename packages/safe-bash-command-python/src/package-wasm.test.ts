import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { Volume, createFsFromVolume } from 'memfs';
// @ts-expect-error The build helper has no public TypeScript API.
import { stripWasmDebug } from '../../../scripts/strip-wasm-debug.mjs';

test('packages executable Python bytes without debug data or a second raw copy', () => {
  const root = new URL('../', import.meta.url);
  const wasm = Buffer.from('AGFzbQEAAAABBQFgAAF/AwIBAAcKAQZhbnN3ZXIAAAoGAQQAQSoL', 'base64');
  const name = Buffer.from('.debug_info');
  const debug = Buffer.concat([Buffer.from([0, name.length + 2, name.length]), name, Buffer.from([42])]);
  const volume = Volume.fromJSON({
    [fileURLToPath(new URL('src/vendor/python.wasm', root))]: Buffer.concat([wasm, debug]),
    [fileURLToPath(new URL('src/vendor/LICENSE.python', root))]: 'Python license',
    [fileURLToPath(new URL('src/vendor/README.md', root))]: 'Build notes',
    [fileURLToPath(new URL('dist/vendor/python.wasm', root))]: 'stale raw asset',
  });
  const fs = createFsFromVolume(volume);
  const source = readFileSync(new URL('scripts/package-wasm.mjs', root), 'utf8');
  const script = source.split('\n').filter(line => !line.startsWith('import ')).join('\n')
    .split('import.meta.url').join('scriptUrl');
  runInNewContext(script, { ...fs, URL, stripWasmDebug, brotliCompressSync, constants,
    scriptUrl: new URL('scripts/package-wasm.mjs', root).href });
  const restored = brotliDecompressSync(fs.readFileSync(new URL('dist/vendor/python.wasm.br', root)) as Buffer);
  assert.deepEqual(restored, wasm);
  assert.equal((new WebAssembly.Instance(new WebAssembly.Module(restored)).exports.answer as () => number)(), 42);
  assert.deepEqual(fs.readdirSync(new URL('dist/vendor/', root)).sort(), ['LICENSE.python', 'python.wasm.br']);
  assert.equal(fs.readFileSync(new URL('dist/vendor/LICENSE.python', root), 'utf8'), 'Python license');
});
