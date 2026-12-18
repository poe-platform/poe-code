import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadMediaAssets } from './platform.browser.js';

test('preloading keeps unused modules uncompiled and shares the first compilation', async t => {
  const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const compile = WebAssembly.compile;
  let compilations = 0;
  t.mock.method(globalThis, 'fetch', async (url: URL) => new Response(url.pathname.endsWith('.wasm') ? wasm : 'trusted glue'));
  t.mock.method(WebAssembly, 'compile', async (bytes: BufferSource) => { compilations++; return compile(bytes); });
  const runtime = await loadMediaAssets(new URL('https://assets.invalid/'), 'tool');
  assert.equal(runtime.source, 'trusted glue');
  assert.equal(compilations, 0);
  assert.equal(runtime.module, runtime.module);
  assert.ok(await runtime.module instanceof WebAssembly.Module);
  assert.equal(compilations, 1);
});
