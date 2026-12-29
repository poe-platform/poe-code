import { expect, test, vi } from 'vitest';
import { createMemoryFuseFileSystem } from './index.js';

test('owned buffers retain caller admission through snapshots and release it on last close', async () => {
  let live = 0;
  const fs = createMemoryFuseFileSystem({}, { reserve(bytes) {
    live += bytes;
    return () => { live -= bytes; };
  } });
  try {
    const name = new TextEncoder().encode('data');
    const file = await fs.create!(fs.root, name, { flag: 'wx', access: 'readwrite' });
    await fs.write!(file.ino, file.fh, 0n, new Uint8Array(128).fill(1));
    expect(live).toBe(128);
    const snapshot = await fs.openSnapshot!(file.ino);
    await fs.write!(file.ino, file.fh, 0n, Uint8Array.of(2));
    expect(live).toBe(256);
    expect((await fs.read(file.ino, snapshot, 0n, 1))[0]).toBe(1);
    await fs.unlink!(fs.root, name);
    await fs.forget(file.ino, 1);
    await fs.release(file.ino, file.fh);
    expect(live).toBe(256);
    await fs.release(file.ino, snapshot);
    expect(live).toBe(0);
  } finally { await fs.destroy(); }
  expect(live).toBe(0);
});

test('allocation failure returns caller admission and leaves the filesystem usable', async () => {
  let live = 0;
  const fs = createMemoryFuseFileSystem({}, { reserve(bytes) {
    live += bytes; return () => { live -= bytes; };
  } });
  try {
    const file = await fs.create!(fs.root, new TextEncoder().encode('data'), { flag: 'wx', access: 'readwrite' });
    const input = new Uint8Array(128);
    vi.stubGlobal('Uint8Array', new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === 128) throw new RangeError('allocation failed');
        return Reflect.construct(target, args);
      },
    }));
    await expect(fs.write!(file.ino, file.fh, 0n, input)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(live).toBe(0);
    vi.unstubAllGlobals();
    await fs.write!(file.ino, file.fh, 0n, input);
    expect(live).toBe(128);
  } finally { vi.unstubAllGlobals(); await fs.destroy(); }
  expect(live).toBe(0);
});

test('failed publication releases admitted chunks without publishing a partial file', async () => {
  let live = 0;
  const reason = new Error('source failed');
  const fs = createMemoryFuseFileSystem({}, { reserve(bytes) {
    live += bytes; return () => { live -= bytes; };
  } });
  try {
    const name = new TextEncoder().encode('data');
    const source = async function* () { yield new Uint8Array(128); throw reason; };
    await expect(fs.publish!(fs.root, name, source(), { expected: null })).rejects.toBe(reason);
    expect(live).toBe(0);
    await expect(fs.lookup(fs.root, name)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await fs.destroy(); }
});

for (const reason of [new Error('caller memory refusal'), undefined]) test(`refused growth preserves bytes and caller reason: ${reason}`, async () => {
  let live = 0, refuse = false;
  const fs = createMemoryFuseFileSystem({}, { reserve(bytes) {
    if (refuse) throw reason;
    live += bytes;
    return () => { live -= bytes; };
  } });
  try {
    const file = await fs.create!(fs.root, new TextEncoder().encode('data'), { flag: 'wx', access: 'readwrite' });
    await fs.write!(file.ino, file.fh, 0n, new Uint8Array(128).fill(7));
    refuse = true;
    await expect(fs.write!(file.ino, file.fh, 128n, Uint8Array.of(8))).rejects.toBe(reason);
    expect(live).toBe(128);
    expect((await fs.getattr(file.ino)).size).toBe(128n);
    expect(await fs.read(file.ino, file.fh, 0n, 128)).toEqual(new Uint8Array(128).fill(7));
    refuse = false;
    await fs.write!(file.ino, file.fh, 128n, Uint8Array.of(8));
    expect(live).toBe(256);
  } finally { await fs.destroy(); }
  expect(live).toBe(0);
});
