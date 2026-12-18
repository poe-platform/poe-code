import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preloadImageMagickWasm } from './index.js';

test('preloading assets does not compile unused media engines', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  await preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url));
  assert.equal(compile.mock.callCount(), 0);
});
