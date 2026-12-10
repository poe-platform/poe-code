import {expect, test} from 'vitest';
import {createMemoryFuseFileSystem} from '../src/fs/memory/index.js';
import {writeFuseFile} from '../src/fs/fuse-runtime.js';

test('a refused first write preserves the provider error without invoking its code getter', async () => {
  const memory = createMemoryFuseFileSystem();
  let inspected = 0;
  const failure = Object.defineProperty(new Error('write failed'), 'code', {
    get() { inspected++; throw new Error('unexpected code read'); }
  });
  const core = {...memory, async write() { throw failure; }};
  try {
    await expect(writeFuseFile(core, '/file', Uint8Array.of(1))).rejects.toBe(failure);
    expect(inspected).toBe(0);
  } finally { await memory.destroy(); }
});
