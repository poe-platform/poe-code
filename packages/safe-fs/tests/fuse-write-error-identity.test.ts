import {expect, test} from 'vitest';
import {createMemoryFuseFileSystem} from '../src/fs/memory/index.js';
import {readFuseFile, writeFuseFile} from '../src/fs/fuse-runtime.js';
import {setattrFusePath} from '../src/fs/fuse-path-mutations.js';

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

for (const path of ['/locked.yml', 'locked.yml']) {
  test('write denial preserves the requested operand ' + path, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/locked.yml', new TextEncoder().encode('preserve\n'));
      await setattrFusePath(fs, '/locked.yml', {mode: 0o444});
      await expect(writeFuseFile(fs, path, Uint8Array.of(42))).rejects.toMatchObject({
        code: 'EACCES', syscall: 'open', path,
        message: "EACCES: permission denied, open '" + path + "'",
      });
      expect(await readFuseFile(fs, '/locked.yml')).toEqual(new TextEncoder().encode('preserve\n'));
    } finally { await fs.destroy(); }
  });
}
