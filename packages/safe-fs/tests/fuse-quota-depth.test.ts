import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const depth of [64, 256]) {
  test(`generic quota ancestry allocation stays linear at depth ${depth}`, async () => {
    const raw = createMemoryFuseFileSystem();
    // An opaque provider exercises the generic scan instead of memory's census.
    const quota = createQuotaFuseFileSystem(new Proxy(raw, {}), { maxBytes: 1 });
    try {
      let parent = raw.root;
      for (let index = 0; index < depth; index++) {
        const directory = await raw.mkdir!(parent, bytes('d'), 0o755);
        if (parent !== raw.root) await raw.forget(parent, 1);
        parent = directory.ino;
      }
      await raw.forget(parent, 1);
      await writeFuseFile(raw, '/file', bytes('x'));
      const file = await quota.lookup(quota.root, bytes('file'));
      const fh = await quota.open(file.ino, { access: 'readwrite' });
      let copied = 0;
      vi.stubGlobal('Set', new Proxy(Set, {
        construct(target, args, newTarget) {
          if (Array.isArray(args[0]) && args[0][0] === raw.root) copied += args[0].length;
          return Reflect.construct(target, args, newTarget);
        },
      }));
      try { await quota.write!(file.ino, fh, 0n, bytes('y')); }
      finally { vi.unstubAllGlobals(); }
      assert.deepEqual(await readFuseFile(raw, '/file'), bytes('y'));
      assert.ok(copied <= 8 * depth, `${copied} copied ancestor entries at depth ${depth}`);
      await assert.rejects(quota.append!(file.ino, fh, bytes('z')), { code: 'ENOSPC' });
    } finally { await quota.destroy(); await raw.destroy(); }
  });
}

for (const cycle of [false, true]) {
  test(`generic quota ${cycle ? 'rejects ancestor cycles and recovers' : 'revisits sibling directory aliases and charges both paths'}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const directory = await raw.mkdir!(raw.root, bytes('dir'), 0o755);
    await raw.forget(directory.ino, 1);
    await writeFuseFile(raw, '/dir/file', bytes('x'));
    const quota = createQuotaFuseFileSystem(new Proxy(raw, {}), { maxBytes: 4 });
    const dir = await quota.lookup(quota.root, bytes('dir'));
    const file = await quota.lookup(dir.ino, bytes('file'));
    const fh = await quota.open(file.ino, { access: 'readwrite' });
    const read = raw.readdir, find = raw.lookup;
    const lookup = vi.spyOn(raw, 'lookup'), forget = vi.spyOn(raw, 'forget');
    const opendir = vi.spyOn(raw, 'opendir'), releasedir = vi.spyOn(raw, 'releasedir');
    raw.readdir = async (...args) => {
      const page = await read(...args);
      if (args[0] === (cycle ? dir.ino : raw.root) && args[2] === 0n) {
        return { entries: [...page.entries, { name: bytes('alias'), type: 'directory', nextOffset: 100n }], eof: true };
      }
      return page;
    };
    lookup.mockImplementation((ino, name, controls) =>
      new TextDecoder().decode(name) === 'alias'
        ? find(raw.root, bytes('dir'), controls)
        : find(ino, name, controls));
    try {
      if (cycle) {
        await assert.rejects(quota.append!(file.ino, fh, bytes('y')), { code: 'ELOOP' });
        assert.deepEqual(await quota.read(file.ino, fh, 0n, 1), bytes('x'));
      } else {
        await quota.append!(file.ino, fh, bytes('y'));
        await assert.rejects(quota.append!(file.ino, fh, bytes('z')), { code: 'ENOSPC' });
      }
      assert.equal(releasedir.mock.calls.length, opendir.mock.calls.length);
      assert.equal(forget.mock.calls.length, lookup.mock.calls.length);
      raw.readdir = read;
      await quota.append!(file.ino, fh, bytes('z'));
      assert.deepEqual(await readFuseFile(raw, '/dir/file'), bytes(cycle ? 'xz' : 'xyz'));
    } finally {
      vi.restoreAllMocks();
      await quota.destroy(); await raw.destroy();
    }
  });
}
