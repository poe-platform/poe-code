import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import type { FuseFileHandle, FuseInode } from '../src/contracts/fuse.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const count of [16, 64]) for (const perFile of [1, 3]) {
  test(`generic quota scans ${count} retained files with ${perFile} handles each in linear handle visits`, async () => {
    const raw = createMemoryFuseFileSystem();
    // An opaque provider deliberately exercises admission without the memory census.
    const quota = createQuotaFuseFileSystem(new Proxy(raw, {}), { maxBytes: count });
    const files: Array<{ ino: FuseInode; fh: FuseFileHandle }> = [];
    try {
      for (let index = 0; index < count; index++) {
        await writeFuseFile(raw, '/file' + index, bytes('x'));
        const entry = await quota.lookup(quota.root, bytes('file' + index));
        for (let handle = 0; handle < perFile; handle++) {
          files.push({ ino: entry.ino, fh: await quota.open(entry.ino, { access: 'readwrite' }) });
        }
      }
      const file = files[0]!;
      const iterate = Map.prototype[Symbol.iterator];
      const matching = new Set<Map<unknown, unknown>>();
      let visits = 0;
      const spy = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
        const iterator = iterate.call(this);
        if (this.get(file.fh) === file.ino) {
          matching.add(this);
          const next = iterator.next.bind(iterator);
          iterator.next = () => {
            const entry = next();
            if (!entry.done) visits++;
            return entry;
          };
        }
        return iterator;
      });
      try { await quota.write!(file.ino, file.fh, 0n, bytes('y')); }
      finally { spy.mockRestore(); }
      assert.equal(matching.size, 1, 'instrumentation selects only the quota handle map');
      assert.ok(visits <= files.length * 4, `${visits} handle visits for ${files.length} live handles`);
      assert.deepEqual(await readFuseFile(raw, '/file0'), bytes('y'));
      await assert.rejects(quota.append!(file.ino, file.fh, bytes('z')), { code: 'ENOSPC' });
    } finally { await quota.destroy(); await raw.destroy(); }
  });
}

for (const retention of ['handle', 'reference'] as const) {
  test(`generic quota settles anonymous ${retention} retirement between grouped inode reads`, async () => {
    const raw = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem(new Proxy(raw, {}), { maxBytes: 5 });
    try {
      await writeFuseFile(raw, '/file', bytes('x'));
      const file = await quota.lookup(quota.root, bytes('file'));
      const fh = await quota.open(file.ino, { access: 'readwrite' });
      const anonymous = await quota.createAnonymous!(quota.root, 0o600);
      await quota.write!(anonymous.ino, anonymous.fh, 0n, bytes('held'));
      if (retention === 'handle') await quota.forget(anonymous.ino, 1);
      else await quota.release(anonymous.ino, anonymous.fh);
      const getattr = raw.getattr;
      let retired = false;
      raw.getattr = async (ino, handle, controls) => {
        if (handle === undefined && !retired) {
          retired = true;
          if (retention === 'handle') await quota.release(anonymous.ino, anonymous.fh);
          else await quota.forget(anonymous.ino, 1);
        }
        return getattr(ino, handle, controls);
      };
      await quota.append!(file.ino, fh, bytes('1234'));
      assert.equal(retired, true);
      assert.deepEqual(await readFuseFile(raw, '/file'), bytes('x1234'));
      await assert.rejects(quota.append!(file.ino, fh, bytes('!')), { code: 'ENOSPC' });
    } finally { await quota.destroy(); await raw.destroy(); }
  });
}

test('generic quota preserves metadata failures while scanning grouped handles', async () => {
  const raw = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem(new Proxy(raw, {}), { maxBytes: 5 });
  try {
    await writeFuseFile(raw, '/file', bytes('x'));
    const file = await quota.lookup(quota.root, bytes('file'));
    const fh = await quota.open(file.ino, { access: 'readwrite' });
    const getattr = raw.getattr;
    raw.getattr = async (ino, handle, controls) => {
      if (handle === undefined) throw false;
      return getattr(ino, handle, controls);
    };
    await assert.rejects(quota.write!(file.ino, fh, 0n, bytes('y')), error => error === false);
    raw.getattr = getattr;
    assert.deepEqual(await readFuseFile(raw, '/file'), bytes('x'));
  } finally { await quota.destroy(); await raw.destroy(); }
});
