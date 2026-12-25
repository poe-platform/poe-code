import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createDeviceFuseFileSystem } from '../src/fs/devices/fuse.js';
import { compareFuseInodes } from '../src/fs/fuse-identity.js';
import { resolveFusePath, openFuseFile, writeFuseFile, readFuseDirectory } from '../src/fs/fuse-runtime.js';
import { mkdirFusePath, renameFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';

it('delegates host descriptors through retained lookups, aliases and replacement', async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, '/file', Uint8Array.of(65));
  const original = await openFuseFile(memory, '/file', { flag: 'r' }); let opens = 0;
  const source = { identity: {}, backing: { fs: memory, ino: original.ino },
    getattr: async () => original.attr, access: async () => {}, open: async () => { opens++; throw new Error('Unexpected open'); } };
  const host = createDeviceFuseFileSystem(memory, { keys: () => [0, 7], get: fd => fd === 0 || fd === 7 ? source : undefined });
  const fs = createDeviceFuseFileSystem(host, { keys: () => [], get: () => null });
  const held = await resolveFusePath(host, '/dev/fd/7');
  await symlinkFusePath(memory, '/dev/fd', '/alias');
  await renameFusePath(memory, '/file', '/retained'); await writeFuseFile(memory, '/file', Uint8Array.of(66));
  try {
    for (const path of ['/dev/fd/7', '/dev/fd/007', '/dev/stdin', '/alias/7']) {
      const descriptor = await resolveFusePath(fs, path), retained = await resolveFusePath(fs, '/retained'), replaced = await resolveFusePath(fs, '/file');
      try {
        expect(await compareFuseInodes(fs, descriptor.ino, host, held.ino, {})).toBe(true);
        expect(await fs.sameInode!(descriptor.ino, retained.ino)).toBe(true);
        expect(await fs.sameInode!(descriptor.ino, replaced.ino)).toBe(false);
      } finally { await descriptor.forget(); await retained.forget(); await replaced.forget(); }
    }
    expect(opens).toBe(0);
  } finally { await held.forget(); await fs.destroy(); await host.destroy(); await original.release(); await memory.destroy(); }
});

it('lists delegated descriptors once while hiding explicitly unavailable endpoints', async () => {
  const memory = createMemoryFuseFileSystem();
  const source = { identity: {}, getattr: async () => ({ type: 'fifo' as const, size: 0n }), access: async () => {},
    open: async () => { throw new Error('Unexpected open'); } };
  const host = createDeviceFuseFileSystem(memory, { keys: () => [0, 1, 7, 8], get: fd => [0, 1, 7, 8].includes(fd) ? source : undefined });
  const own = { ...source, identity: {} };
  const fs = createDeviceFuseFileSystem(host, { keys: () => [2, 7], get: fd => fd === 2 ? own : fd === 1 || fd === 8 ? undefined : null });
  try {
    const names = async (path: string) => (await readFuseDirectory(fs, path)).map(entry => new TextDecoder().decode(entry.name)).sort();
    expect(await names('/dev/fd')).toEqual(['0', '2', '7']);
    expect(await names('/dev')).toEqual(['fd', 'stderr', 'stdin']);
    await expect(resolveFusePath(fs, '/dev/fd/8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(resolveFusePath(fs, '/dev/stdout')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(resolveFusePath(fs, '/dev/fd/99')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await fs.destroy(); await host.destroy(); await memory.destroy(); }
});

it('delegates relative backing symlinks without reopening a replaced parent directory', async () => {
  const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, '/dev/fd', { recursive: true });
  await writeFuseFile(memory, '/dev/fd/target', Uint8Array.of(65)); await symlinkFusePath(memory, 'target', '/dev/fd/7');
  const fs = createDeviceFuseFileSystem(memory, { keys: () => [], get: () => null });
  const readlink = memory.readlink.bind(memory); let renamed = false;
  memory.readlink = async (...args) => {
    const target = await readlink(...args);
    if (!renamed) {
      renamed = true; await renameFusePath(memory, '/dev/fd', '/retained'); await mkdirFusePath(memory, '/dev/fd');
      await writeFuseFile(memory, '/dev/fd/target', Uint8Array.of(66));
    }
    return target;
  };
  try {
    const entry = await resolveFusePath(fs, '/dev/fd/7'), original = await resolveFusePath(memory, '/retained/target');
    try { expect(await compareFuseInodes(fs, entry.ino, memory, original.ino, {})).toBe(true); }
    finally { await entry.forget(); await original.forget(); }
    expect(renamed).toBe(true);
  } finally { memory.readlink = readlink; await fs.destroy(); await memory.destroy(); }
});

it('releases every delegated lookup when acquisition cancels with a falsy reason', async () => {
  const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, '/dev/fd', { recursive: true });
  await writeFuseFile(memory, '/dev/fd/7', Uint8Array.of(65));
  const lookup = memory.lookup.bind(memory), forget = memory.forget.bind(memory), controller = new AbortController();
  let live = 0;
  memory.lookup = async (...args) => {
    const entry = await lookup(...args); live++;
    if (new TextDecoder().decode(args[1]) === '7') controller.abort(false);
    return entry;
  };
  memory.forget = async (ino, count) => { await forget(ino, count); live -= count; };
  const fs = createDeviceFuseFileSystem(memory, { keys: () => [], get: () => null });
  try {
    await expect(resolveFusePath(fs, '/dev/fd/7', { signal: controller.signal })).rejects.toBe(false);
    expect(live).toBe(0);
  } finally { await fs.destroy(); memory.lookup = lookup; memory.forget = forget; await memory.destroy(); }
});

for (const failCleanup of [false, true]) it(`retires delegated and ordinary lookup ownership together (cleanup failure=${failCleanup})`, async () => {
  const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, '/dev/fd', { recursive: true });
  await writeFuseFile(memory, '/dev/fd/7', Uint8Array.of(65));
  const lookup = memory.lookup.bind(memory), forget = memory.forget.bind(memory), failure = new Error('host cleanup');
  let live = 0, fail = false;
  memory.lookup = async (...args) => { const entry = await lookup(...args); live++; return entry; };
  memory.forget = async (ino, count) => { await forget(ino, count); live -= count; if (fail) { fail = false; throw failure; } };
  const fs = createDeviceFuseFileSystem(memory, { keys: () => [], get: () => null });
  try {
    const first = await resolveFusePath(fs, '/dev/fd/7'), second = await resolveFusePath(fs, '/dev/fd/7');
    expect(await fs.sameInode!(first.ino, second.ino)).toBe(true);
    const fh = await fs.open(first.ino, { access: 'read' });
    await first.forget(); await second.forget();
    expect(live).toBe(0); expect(await fs.read(first.ino, fh, 0n, 1)).toEqual(Uint8Array.of(65));
    await fs.release(first.ino, fh);
    // Destruction also owns lookup chains the caller has not explicitly forgotten.
    await resolveFusePath(fs, '/dev/fd/7'); await resolveFusePath(fs, '/dev/fd/7');
    fail = failCleanup;
    if (failCleanup) await expect(fs.destroy()).rejects.toBe(failure); else await fs.destroy();
    expect(live).toBe(0);
  } finally { await fs.destroy().catch(() => {}); memory.lookup = lookup; memory.forget = forget; await memory.destroy(); }
});

it('lists canonical delegated descriptor names without exposing raw numeric aliases', async () => {
  const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, '/dev/fd', { recursive: true });
  for (const name of ['7', '007', '9007199254740992']) await writeFuseFile(memory, '/dev/fd/' + name, Uint8Array.of(65));
  const fs = createDeviceFuseFileSystem(memory, { keys: () => [], get: () => null });
  try {
    const names = (await readFuseDirectory(fs, '/dev/fd')).map(entry => new TextDecoder().decode(entry.name));
    expect(names).toEqual(['7']);
  } finally { await fs.destroy(); await memory.destroy(); }
});

it('keeps a selected host endpoint alive when the host rebinds its descriptor', async () => {
  const memory = createMemoryFuseFileSystem(), attr = { type: 'fifo' as const, size: 0n };
  const opened: number[] = [], released: number[] = [];
  const sources = [65, 66].map(byte => ({ identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => { opened.push(byte); return { getattr: async () => attr, read: async () => Uint8Array.of(byte), release: async () => { released.push(byte); } }; } }));
  let selected = sources[0];
  const host = createDeviceFuseFileSystem(memory, { keys: () => [7], get: fd => fd === 7 ? selected : undefined });
  const fs = createDeviceFuseFileSystem(host, { keys: () => [], get: () => null });
  const first = await resolveFusePath(fs, '/dev/fd/7'); selected = sources[1];
  const second = await resolveFusePath(fs, '/dev/fd/7');
  try {
    expect(await fs.sameInode!(first.ino, second.ino)).toBe(false);
    for (const [entry, expected] of [[first, 65], [second, 66]] as const) {
      const fh = await fs.open(entry.ino, { access: 'read' });
      try { expect(await fs.read(entry.ino, fh, 0n, 1)).toEqual(Uint8Array.of(expected)); }
      finally { await fs.release(entry.ino, fh); }
    }
    expect(opened).toEqual([65, 66]); expect(released).toEqual([65, 66]);
  } finally { await first.forget(); await second.forget(); await fs.destroy(); await host.destroy(); await memory.destroy(); }
});

for (const delegated of [false, true]) it(`honors cancellation while filtering a host descriptor (delegated=${delegated})`, async () => {
  const memory = createMemoryFuseFileSystem(), controller = new AbortController(); let calls = 0;
  const source = { identity: {}, getattr: async () => ({ type: 'fifo' as const, size: 0n }), access: async () => {},
    open: async () => { throw new Error('Unexpected open'); } };
  const host = createDeviceFuseFileSystem(memory, { keys: () => [7, 8], get: fd => fd === 7 || fd === 8 ? source : undefined });
  const fs = createDeviceFuseFileSystem(host, { keys: () => [], get: () => { calls++; controller.abort(false); return delegated ? null : undefined; } });
  const entry = await resolveFusePath(fs, '/dev/fd'), dh = await fs.opendir(entry.ino);
  try {
    await expect(fs.readdir(entry.ino, dh, 0n, 128, { signal: controller.signal })).rejects.toBe(false);
    expect(calls).toBe(1);
  } finally { await fs.releasedir(entry.ino, dh); await entry.forget(); await fs.destroy(); await host.destroy(); await memory.destroy(); }
});

it('honors cancellation from an unavailable standard alias before querying another endpoint', async () => {
  const controller = new AbortController(); let calls = 0;
  const fs = createDeviceFuseFileSystem(undefined, { keys: () => [], get: () => { calls++; controller.abort(false); return undefined; } });
  const entry = await resolveFusePath(fs, '/'), dh = await fs.opendir(entry.ino);
  try {
    await expect(fs.readdir(entry.ino, dh, 0n, 128, { signal: controller.signal })).rejects.toBe(false);
    expect(calls).toBe(1);
  } finally { await fs.releasedir(entry.ino, dh); await entry.forget(); await fs.destroy(); }
});

it('honors cancellation from an exhausted descriptor iterator', async () => {
  const controller = new AbortController();
  const fs = createDeviceFuseFileSystem(undefined, {
    *keys() { controller.abort(false); }, get: () => { throw new Error('No descriptor was yielded'); },
  });
  const entry = await resolveFusePath(fs, '/fd'), dh = await fs.opendir(entry.ino);
  try { await expect(fs.readdir(entry.ino, dh, 0n, 128, { signal: controller.signal })).rejects.toBe(false); }
  finally { await fs.releasedir(entry.ino, dh); await entry.forget(); await fs.destroy(); }
});

for (const maximum of [0, 1]) it(`preserves cancellation over a stale descriptor cursor (maximum=${maximum})`, async () => {
  const controller = new AbortController(); let cancel = false;
  const source = { identity: {}, getattr: async () => ({ type: 'fifo' as const, size: 0n }), access: async () => {},
    open: async () => { throw new Error('Unexpected open'); } };
  const fs = createDeviceFuseFileSystem(undefined, { keys: () => [7], get: () => {
    if (cancel) { controller.abort(false); return undefined; }
    return source;
  } });
  const entry = await resolveFusePath(fs, '/fd'), dh = await fs.opendir(entry.ino);
  try {
    const first = await fs.readdir(entry.ino, dh, 0n, 1); cancel = true;
    await expect(fs.readdir(entry.ino, dh, first.entries[0]!.nextOffset, maximum, { signal: controller.signal })).rejects.toBe(false);
  } finally { await fs.releasedir(entry.ino, dh); await entry.forget(); await fs.destroy(); }
});

for (const failAttribute of [false, true]) for (const path of ['/', '/fd']) it(`honors cancellation during descriptor revalidation (${path}, attribute failure=${failAttribute})`, async () => {
  const controller = new AbortController(); let calls = 0;
  const source = { identity: {}, getattr: async () => {
    if (failAttribute) throw new Error('host attribute');
    return { type: 'fifo' as const, size: 0n };
  }, access: async () => {}, open: async () => { throw new Error('Unexpected open'); } };
  const fs = createDeviceFuseFileSystem(undefined, { keys: () => [7, 8], get: () => {
    if (++calls === 2) { controller.abort(false); return undefined; }
    return source;
  } });
  const entry = await resolveFusePath(fs, path), dh = await fs.opendir(entry.ino);
  try {
    await expect(fs.readdir(entry.ino, dh, 0n, 128, { signal: controller.signal })).rejects.toBe(false);
    expect(calls).toBe(2);
  } finally { await fs.releasedir(entry.ino, dh); await entry.forget(); await fs.destroy(); }
});

for (const phase of ['keys', 'iterator']) it(`stops after cancellation while creating a descriptor iterator (${phase})`, async () => {
  const controller = new AbortController(), calls: string[] = [];
  const fs = createDeviceFuseFileSystem(undefined, { keys: () => {
    calls.push('keys'); if (phase === 'keys') controller.abort(false);
    return { [Symbol.iterator]() {
      calls.push('iterator'); controller.abort(false);
      return { next() { calls.push('next'); return { done: true as const, value: undefined }; } };
    } };
  }, get: () => undefined });
  const entry = await resolveFusePath(fs, '/fd'), dh = await fs.opendir(entry.ino);
  try {
    await expect(fs.readdir(entry.ino, dh, 0n, 128, { signal: controller.signal })).rejects.toBe(false);
    expect(calls).toEqual(phase === 'keys' ? ['keys'] : ['keys', 'iterator']);
  } finally { await fs.releasedir(entry.ino, dh); await entry.forget(); await fs.destroy(); }
});
