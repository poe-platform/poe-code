import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { preloadImageMagickWasm } from './index.js';

test('preloading assets does not compile unused media engines', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  const requests: string[] = [];
  await preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url), async url => {
    requests.push(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
    return readFile(url);
  });
  assert.deepEqual(requests, ['magick.wasm.br']);
  assert.equal(compile.mock.callCount(), 0);
});
