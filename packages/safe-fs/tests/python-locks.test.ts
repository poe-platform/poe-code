import { expect, test } from 'vitest';
import { PythonFileSystem } from '../src/python/filesystem.js';
import { MemoryStore } from '../src/fs/memory/store.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createMountFuseFileSystem } from '../src/fs/mount/fuse.js';
import { createDeviceFuseFileSystem } from '../src/fs/devices/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { linkFusePath } from '../src/fs/fuse-path-mutations.js';
import { openFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';

const lock = (service: PythonFileSystem, handle: number, type = 1, start = 0, end: number | null = null) =>
  service.dispatch({ op: 'setlk', args: [handle, type, start, end] });
const open = (service: PythonFileSystem, path = '/db') => service.dispatch({ op: 'open', args: [path, 2, 0] }) as Promise<number>;

test('Python locks span hard links, filesystem views and scoped mounted device wrappers', async () => {
  const store = new MemoryStore();
  const first = store.createFuseFileSystem(), second = store.createFuseFileSystem();
  await writeFuseFile(first, '/db', new Uint8Array(4));
  await linkFusePath(first, '/db', '/alias');
  const mounted = createMountFuseFileSystem([{ path: '/', core: second, readOnly: false }]);
  const devices = createDeviceFuseFileSystem(mounted);
  const controller = new AbortController();
  const scoped = scopeFuseFileSystem(devices, () => {}, controller.signal);
  const a = new PythonFileSystem(first, { cwd: '/' }), b = new PythonFileSystem(scoped, { cwd: '/', signal: controller.signal });
  try {
    const ah = await open(a), bh = await open(b, '/alias');
    await lock(a, ah);
    await expect(lock(b, bh)).rejects.toMatchObject({ code: 'EAGAIN' });
    await lock(a, ah, 2);
    await lock(b, bh);
    controller.abort();
    await b.close();
    await lock(a, ah);
  } finally { await a.close(); await b.close(); await scoped.destroy(); await devices.destroy(); await mounted.destroy(); await first.destroy(); await second.destroy(); }
});

test('close releases session locks even when flush fails and other descriptors remain', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/db', new Uint8Array());
  const a = new PythonFileSystem(fs, { cwd: '/' }), b = new PythonFileSystem(fs, { cwd: '/' });
  try {
    const ah = await open(a), duplicateOpen = await open(a), bh = await open(b);
    await lock(a, ah);
    const failure = new Error('flush failed');
    fs.flush = async () => { throw failure; };
    await expect(a.dispatch({ op: 'close', args: [duplicateOpen] })).rejects.toBe(failure);
    await lock(b, bh);
    await expect(lock(a, ah)).rejects.toMatchObject({ code: 'EAGAIN' });
    await b.close();
    await lock(a, ah);
  } finally { await a.close(); await b.close(); await fs.destroy(); }
});

test('unsupported providers and invalid lock requests fail explicitly', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/db', new Uint8Array());
  delete fs.getlk;
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    const handle = await open(service);
    await expect(lock(service, handle)).rejects.toMatchObject({ code: 'ENOTSUP' });
    await expect(lock(service, handle, 3)).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(lock(service, handle, 1, -1)).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(lock(service, handle, 1, 10, 5)).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(lock(service, handle, 1, Number.MAX_SAFE_INTEGER + 1)).rejects.toMatchObject({ code: 'EINVAL' });
  } finally { await service.close(); await fs.destroy(); }
});

test('memory lock ranges coalesce, preserve prior locks on quota failure and retire on release', async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 7 });
  await writeFuseFile(fs, '/db', new Uint8Array());
  const held = await openFuseFile(fs, '/db', { flag: 'r', access: 'readwrite' });
  const other = await openFuseFile(fs, '/db', { flag: 'r', access: 'readwrite' });
  const owner = {}, sibling = {};
  try {
    for (let i = 0n; i < 50n; i++) await fs.setlk!(held.ino, held.fh, owner, { type: 'write', start: i, end: i + 1n });
    await fs.setlk!(other.ino, other.fh, sibling, { type: 'write', start: 60n, end: 70n });
    await expect(fs.setlk!(held.ino, held.fh, owner, { type: 'unlock', start: 10n, end: 20n })).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(fs.setlk!(other.ino, other.fh, sibling, { type: 'write', start: 10n, end: 20n })).rejects.toMatchObject({ code: 'EAGAIN' });
    await held.release();
    await fs.setlk!(other.ino, other.fh, sibling, { type: 'write', start: 10n, end: 20n });
  } finally { await other.release(); await fs.destroy(); }
});
