import { expect, it, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createDeviceFuseFileSystem } from '../src/fs/devices/index.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { iterateFuseDirectory, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';

it('device view streams ordinary directories and merges virtual entries once', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/docs');
  await writeFuseFile(fs, '/docs/a', new Uint8Array());
  await writeFuseFile(fs, '/dev', new Uint8Array());
  const view = createDeviceFuseFileSystem(fs);
  try {
    const root = [];
    for await (const entry of iterateFuseDirectory(view, '/')) root.push({ name: new TextDecoder().decode(entry.name), type: entry.type });
    expect(root.sort((left, right) => left.name.localeCompare(right.name))).toEqual([{ name: 'dev', type: 'directory' }, { name: 'docs', type: 'directory' }]);
    const docs = [];
    for await (const entry of iterateFuseDirectory(view, '/docs')) docs.push(new TextDecoder().decode(entry.name));
    expect(docs).toEqual(['a']);
    const dev = [];
    for await (const entry of iterateFuseDirectory(view, '/dev')) dev.push({ name: new TextDecoder().decode(entry.name), type: entry.type });
    expect(dev).toEqual(['null', 'zero', 'random', 'urandom'].map(name => ({ name, type: 'character' })));
    await expect(iterateFuseDirectory(view, '/dev/null').next()).rejects.toMatchObject({ code: 'ENOTDIR' });
  } finally { await view.destroy(); await fs.destroy(); }
});

it('scoped streams charge admission and advancement and retire on scope cancellation', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/a', new Uint8Array());
  await writeFuseFile(fs, '/b', new Uint8Array());
  const read = fs.readdir.bind(fs);
  vi.spyOn(fs, 'readdir').mockImplementation((ino, dh, offset, _maximum, options) => read(ino, dh, offset, 1, options));
  let charges = 0;
  const close = vi.spyOn(fs, 'releasedir');
  const controller = new AbortController();
  const view = scopeFuseFileSystem(fs, () => { charges++; }, controller.signal);
  try {
    const iterator = iterateFuseDirectory(view, '/');
    await iterator.next();
    expect(charges).toBeGreaterThanOrEqual(2);
    controller.abort(false);
    await expect(iterator.next()).rejects.toBe(false);
    expect(close).toHaveBeenCalledOnce();
  } finally { await view.destroy(); await fs.destroy(); }
});

it('device early return releases the native directory cursor', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/a', new Uint8Array());
  const close = vi.spyOn(fs, 'releasedir');
  const read = vi.spyOn(fs, 'readdir');
  const view = createDeviceFuseFileSystem(fs);
  try {
    const iterator = iterateFuseDirectory(view, '/');
    expect((await iterator.next()).done).toBe(false);
    await iterator.return(undefined);
    expect(close).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalled();
    expect(read.mock.calls.every(call => call[3] <= 128)).toBe(true);
  } finally { await view.destroy(); await fs.destroy(); }
});
