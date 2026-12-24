import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadMediaAssets } from '../dist/platform.browser.js';

test('preloading keeps unused modules uncompiled and shares the first compilation', async t => {
  const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const responses = [new Response('trusted glue'), new Response(wasm)];
  const compile = WebAssembly.compile;
  let compilations = 0;
  t.mock.method(globalThis, 'fetch', async (url: URL) => responses[url.pathname.endsWith('.wasm') ? 1 : 0]!);
  t.mock.method(WebAssembly, 'compile', async (bytes: BufferSource) => { compilations++; return compile(bytes); });
  const runtime = await loadMediaAssets(new URL('https://assets.invalid/'), 'tool');
  assert.equal(runtime.source, 'trusted glue');
  assert.equal(compilations, 0);
  assert.equal(runtime.module, runtime.module);
  assert.ok(await runtime.module instanceof WebAssembly.Module);
  assert.equal(compilations, 1);
});

test('preloading retains supplied Wasm bytes without fetching or copying them', async t => {
  const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const compile = WebAssembly.compile;
  const fetched: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL) => { fetched.push(url.pathname); return new Response('trusted glue'); });
  t.mock.method(WebAssembly, 'compile', async (bytes: BufferSource) => {
    assert.equal(bytes, wasm);
    return compile(bytes);
  });
  const runtime = await loadMediaAssets(new URL('https://assets.invalid/'), 'tool', url => {
    assert.equal(url.pathname, '/tool.wasm');
    return wasm;
  });
  assert.deepEqual(fetched, ['/tool.cjs']);
  assert.ok(await runtime.module instanceof WebAssembly.Module);
});
