import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brotliCompressSync } from 'node:zlib';
import * as browser from '../dist/platform.browser.js';
import * as node from '../dist/platform.node.js';

const wasm = Buffer.from('AGFzbQEAAAABBQFgAAF/AwIBAAcKAQZhbnN3ZXIAAAoGAQQAQSoL', 'base64');
const packed = brotliCompressSync(wasm);
const url = new URL('https://assets.invalid/tool.wasm.br');

for (const [name, platform] of [['node', node], ['browser', browser]] as const) {
  test(`${name} restores an executable compressed asset through the supplied reader`, async () => {
    const controller = new AbortController();
    const original = packed.slice();
    const restored = await platform.readCompressedMediaBytes(url, (requested, signal) => {
      assert.equal(requested, url);
      assert.equal(signal, controller.signal);
      return packed;
    }, controller.signal);
    assert.deepEqual(Buffer.from(restored), wasm);
    assert.deepEqual(packed, original);
    const module = await WebAssembly.compile(restored);
    assert.equal((new WebAssembly.Instance(module).exports.answer as () => number)(), 42);
  });

  test(`${name} stops before reading an already cancelled compressed asset`, async () => {
    const reason = new Error('cancelled');
    await assert.rejects(platform.readCompressedMediaBytes(url, () => {
      assert.fail('must not read');
    }, AbortSignal.abort(reason)), error => error === reason);
  });

  test(`${name} preserves cancellation over a reader failure`, async () => {
    const controller = new AbortController(), reason = new Error('cancelled');
    await assert.rejects(platform.readCompressedMediaBytes(url, () => {
      controller.abort(reason);
      throw new Error('host reader failure');
    }, controller.signal), error => error === reason);
  });

  test(`${name} propagates an uncancelled reader failure`, async () => {
    const reason = new Error('missing asset');
    await assert.rejects(platform.readCompressedMediaBytes(url, () => { throw reason; }), error => error === reason);
  });
}

test('browser decompression needs no native Brotli support', async t => {
  t.mock.method(globalThis, 'DecompressionStream', () => { throw new Error('unavailable'); });
  t.mock.method(globalThis, 'fetch', async (requested: URL) => {
    assert.equal(requested, url);
    return new Response(packed);
  });
  assert.deepEqual(Buffer.from(await browser.readCompressedMediaBytes(url)), wasm);
});
