import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { openFuseFile, readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { fuseQuotaCensuses } from '../src/fs/fuse-atomic.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const count of [16, 64]) {
  test(`overlay quota maps ${count} retained files in linear value visits`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    const quota = createQuotaFuseFileSystem(overlay, { maxBytes: count });
    try {
      for (let index = 0; index < count; index++) await writeFuseFile(upper, '/file' + index, bytes('x'));
      const backing = await upper.lookup(upper.root, bytes('file0'));
      const files = [];
      for (let index = 0; index < count; index++) {
        files.push(await openFuseFile(quota, '/file' + index, { flag: 'r', access: 'readwrite' }));
      }
      const file = files[0]!;
      const values = Map.prototype.values;
      const matching = new Set<Map<unknown, unknown>>();
      let visits = 0;
      const spy = vi.spyOn(Map.prototype, 'values').mockImplementation(function (this: Map<unknown, unknown>) {
        const iterator = values.call(this);
        if (this.get(file.ino) === backing.ino) {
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
      assert.equal(matching.size, 2, 'admission maps retained inodes before and after charging');
      assert.deepEqual(await readFuseFile(upper, '/file0'), bytes('y'));
      assert.ok(visits <= count * 8, `${visits} mapped value visits for ${count} retained files`);
      await assert.rejects(quota.append!(file.ino, file.fh, bytes('z')), { code: 'ENOSPC' });
    } finally { await quota.destroy(); await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
  });
}

test('overlay quota falls back for retained paths sharing one backing inode', async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  const quota = createQuotaFuseFileSystem(overlay, { maxBytes: 6 });
  try {
    await writeFuseFile(upper, '/file', bytes('ab'));
    const backing = await upper.lookup(upper.root, bytes('file'));
    await upper.link!(backing.ino, upper.root, bytes('alias'));
    const file = await openFuseFile(quota, '/file', { flag: 'r', access: 'readwrite' });
    const alias = await openFuseFile(quota, '/alias', { flag: 'r', access: 'readwrite' });
    assert.notEqual(file.ino, alias.ino);
    const census = fuseQuotaCensuses.get(overlay)!;
    const limits = { maxEntries: Infinity, maxDepth: Infinity };
    assert.ok(census([file.ino], limits, {}), 'a single retained path uses the census');
    assert.equal(census([file.ino, alias.ino], limits, {}), undefined);
    await quota.append!(file.ino, file.fh, bytes('c'));
    await assert.rejects(quota.append!(alias.ino, alias.fh, bytes('d')), { code: 'ENOSPC' });
    assert.deepEqual(await readFuseFile(upper, '/file'), bytes('abc'));
    assert.deepEqual(await readFuseFile(upper, '/alias'), bytes('abc'));
  } finally { await quota.destroy(); await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});
