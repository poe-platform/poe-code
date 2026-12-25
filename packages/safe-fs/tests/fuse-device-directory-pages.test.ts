import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { FsError } from '../src/contracts/errors.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createDeviceFuseFileSystem } from '../src/fs/devices/fuse.js';
import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { resolveFusePath } from '../src/fs/fuse-runtime.js';

it('returns a successful short backing page before requesting the next page', async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, '/plain');
  const fs = createDeviceFuseFileSystem(backing);
  const entry = await resolveFusePath(fs, '/plain'), handle = await fs.opendir(entry.ino);
  let reads = 0;
  backing.readdir = async (_ino, _handle, offset) => {
    reads++;
    if (offset !== 0n) throw new FsError('EACCES');
    return { entries: [{ name: new TextEncoder().encode('kept'), type: 'file', nextOffset: 9n }], eof: false };
  };
  try {
    const page = await fs.readdir(entry.ino, handle, 0n, 128);
    expect(page).toEqual({ entries: [{ name: new TextEncoder().encode('kept'), type: 'file', nextOffset: 1n }], eof: false });
    expect(reads).toBe(1);
    await expect(fs.readdir(entry.ino, handle, 1n, 128)).rejects.toMatchObject({ code: 'EACCES' });
    expect(reads).toBe(2);
  } finally { await fs.releasedir(entry.ino, handle); await entry.forget(); await fs.destroy(); await backing.destroy(); }
});

it('copies byte names from another realm using their intrinsic length', async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, '/plain');
  const fs = createDeviceFuseFileSystem(backing);
  const entry = await resolveFusePath(fs, '/plain'), handle = await fs.opendir(entry.ino);
  const name = runInNewContext('new Uint8Array([97, 255])') as Uint8Array;
  Object.defineProperty(name, 'length', { value: 0 });
  Object.defineProperty(name, Symbol.toStringTag, { value: 'forged' });
  backing.readdir = async () => ({ entries: [{ name, type: 'file', nextOffset: 1n }], eof: true });
  try {
    const page = await fs.readdir(entry.ino, handle, 0n, 128);
    name.fill(0);
    expect(page).toEqual({ entries: [{ name: Uint8Array.of(97, 255), type: 'file', nextOffset: 1n }], eof: true });
  } finally { await fs.releasedir(entry.ino, handle); await entry.forget(); await fs.destroy(); await backing.destroy(); }
});
