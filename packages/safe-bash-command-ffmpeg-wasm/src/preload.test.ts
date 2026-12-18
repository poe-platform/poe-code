import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preloadFfmpegWasm } from './index.js';

test('preloading assets does not compile unused media engines', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  await preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url));
  assert.equal(compile.mock.callCount(), 0);
});
