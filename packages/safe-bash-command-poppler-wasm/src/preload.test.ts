import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { preloadPopplerWasm } from './index.js';

test('preloading reads the compressed asset without compiling an unused engine', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  const requests: string[] = [];
  await preloadPopplerWasm(new URL('../dist/runtime/', import.meta.url), async url => {
    requests.push(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
    return readFile(url);
  });
  assert.deepEqual(requests, ['poppler.wasm.br']);
  assert.equal(compile.mock.callCount(), 0);
});
