import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { preloadFfmpegWasm } from './index.js';

test('preloading assets does not compile unused media engines', async t => {
  const compile = t.mock.method(WebAssembly, 'compile');
  const requests: string[] = [];
  await preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url), async url => {
    requests.push(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
    return readFile(url);
  });
  assert.deepEqual(requests.sort(), ['ffmpeg.wasm.br', 'ffprobe.wasm.patch.gz']);
  assert.equal(compile.mock.callCount(), 0);
});
