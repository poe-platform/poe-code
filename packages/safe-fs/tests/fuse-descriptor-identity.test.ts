import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createDeviceFuseFileSystem } from '../src/fs/devices/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { compareFuseInodes } from '../src/fs/fuse-identity.js';
import { openFuseFile, resolveFusePath, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { renameFusePath } from '../src/fs/fuse-path-mutations.js';

it('compares retained descriptor inodes across aliases, replacement and filesystem views', async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, '/file', Uint8Array.of(65));
  const file = await openFuseFile(backing, '/file', { flag: 'r' });
  const source = {
    identity: {}, backing: { fs: backing, ino: file.ino },
    getattr: async () => file.attr, access: async () => {},
    open: async () => { throw new Error('Identity comparison must not reopen the descriptor'); },
  };
  const alias = { ...source, identity: {} };
  const descriptors = { keys: () => [3, 4], get: (fd: number) => fd === 3 ? source : fd === 4 ? alias : undefined };
  const fs = createDeviceFuseFileSystem(backing, descriptors), other = createDeviceFuseFileSystem(backing, descriptors);
  const scoped = scopeFuseFileSystem(other, () => {}, new AbortController().signal);
  const first = await resolveFusePath(fs, '/dev/fd/3'), second = await resolveFusePath(fs, '/dev/fd/4');
  await renameFusePath(backing, '/file', '/retained'); await writeFuseFile(backing, '/file', Uint8Array.of(66));
  const retained = await resolveFusePath(fs, '/retained'), replaced = await resolveFusePath(fs, '/file');
  const external = await resolveFusePath(scoped, '/dev/fd/3');
  try {
    expect(await Promise.all([
      fs.sameInode!(first.ino, second.ino), fs.sameInode!(first.ino, retained.ino), fs.sameInode!(retained.ino, first.ino),
      fs.sameInode!(first.ino, replaced.ino), compareFuseInodes(fs, first.ino, scoped, external.ino, {}),
      compareFuseInodes(fs, first.ino, backing, file.ino, {}),
    ])).toEqual([true, true, true, false, true, true]);
    await first.forget();
    await expect(fs.sameInode!(first.ino, second.ino)).rejects.toMatchObject({ code: 'EBADF' });
  } finally {
    await first.forget(); await second.forget(); await retained.forget(); await replaced.forget(); await external.forget();
    await scoped.destroy(); await other.destroy(); await fs.destroy(); await file.release(); await backing.destroy();
  }
});

it('retains unknown descriptor identity when the backing view provides no proof', async () => {
  const backing = createMemoryFuseFileSystem(); await writeFuseFile(backing, '/file', Uint8Array.of(65));
  const file = await openFuseFile(backing, '/file', { flag: 'r' });
  const unknown = { ...backing }; delete unknown.sameInode;
  const source = {
    identity: {}, backing: { fs: unknown, ino: file.ino },
    getattr: async () => file.attr, access: async () => {}, open: async () => { throw new Error('Unexpected open'); },
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [3], get: fd => fd === 3 ? source : undefined });
  const descriptor = await resolveFusePath(fs, '/dev/fd/3'), entry = await resolveFusePath(fs, '/file');
  try {
    expect(await fs.sameInode!(descriptor.ino, entry.ino)).toBeUndefined();
    expect(await compareFuseInodes(fs, descriptor.ino, backing, file.ino, {})).toBeUndefined();
    expect(await fs.sameInode!(descriptor.ino, descriptor.ino)).toBe(true);
  } finally { await descriptor.forget(); await entry.forget(); await fs.destroy(); await file.release(); await backing.destroy(); }
});

it('validates the borrowed descriptor inode and honors cancellation during identity comparison', async () => {
  const backing = createMemoryFuseFileSystem(); await writeFuseFile(backing, '/file', Uint8Array.of(65));
  const file = await openFuseFile(backing, '/file', { flag: 'r' });
  const source = {
    identity: {}, backing: { fs: backing, ino: file.ino },
    getattr: async () => file.attr, access: async () => {}, open: async () => { throw new Error('Unexpected open'); },
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [3], get: fd => fd === 3 ? source : undefined });
  const descriptor = await resolveFusePath(fs, '/dev/fd/3'), entry = await resolveFusePath(fs, '/file');
  const compare = backing.sameInode!, controller = new AbortController(), reason = new Error('Cancel retained identity');
  let calls = 0;
  backing.sameInode = async (...args) => { calls++; const result = await compare(...args); controller.abort(reason); return result; };
  try {
    await expect(fs.sameInode!(descriptor.ino, entry.ino, { signal: controller.signal })).rejects.toBe(reason);
    expect(calls).toBe(1);
    backing.sameInode = compare;
    await entry.forget(); await file.release();
    await expect(fs.sameInode!(descriptor.ino, descriptor.ino)).rejects.toMatchObject({ code: 'EBADF' });
  } finally { backing.sameInode = compare; await descriptor.forget(); await entry.forget(); await fs.destroy(); await file.release(); await backing.destroy(); }
});


for (const crossView of [false, true]) it(`honors cancellation from a backing-reference getter (crossView=${crossView})`, async () => {
  const backing = createMemoryFuseFileSystem(); await writeFuseFile(backing, '/file', Uint8Array.of(65));
  const file = await openFuseFile(backing, '/file', { flag: 'r' }), controller = new AbortController();
  let reads = 0;
  const source = {
    identity: {},
    get backing() { reads++; controller.abort(false); return { fs: backing, ino: file.ino }; },
    getattr: async () => file.attr, access: async () => {}, open: async () => { throw new Error('Unexpected open'); },
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [3], get: fd => fd === 3 ? source : undefined });
  const descriptor = await resolveFusePath(fs, '/dev/fd/3'), entry = await resolveFusePath(fs, '/file');
  try {
    const options = { signal: controller.signal };
    await expect(crossView ? compareFuseInodes(fs, descriptor.ino, backing, file.ino, options) : fs.sameInode!(descriptor.ino, entry.ino, options)).rejects.toBe(false);
    expect(reads).toBe(1);
  } finally { await descriptor.forget(); await entry.forget(); await fs.destroy(); await file.release(); await backing.destroy(); }
});


it('checks cancellation before taking the synthetic-identity path', async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = new Proxy({ identity: {},
    getattr: async () => ({ type: 'fifo' as const, size: 0n }), access: async () => {},
    open: async () => { throw new Error('Unexpected open'); },
  }, { get(target, key, receiver) {
    if (key === 'backing') controller.abort(false);
    return Reflect.get(target, key, receiver);
  } });
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [3], get: fd => fd === 3 ? source : undefined });
  const descriptor = await resolveFusePath(fs, '/dev/fd/3');
  try { await expect(fs.sameInode!(descriptor.ino, descriptor.ino, { signal: controller.signal })).rejects.toBe(false); }
  finally { await descriptor.forget(); await fs.destroy(); await backing.destroy(); }
});
