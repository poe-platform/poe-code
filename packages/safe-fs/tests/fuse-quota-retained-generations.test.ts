import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { FuseFileHandle, FuseInode } from '../src/contracts/fuse.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { openFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';

for (const count of [32, 128]) {
  test(`quota admits a write with ${count} old snapshots in linear retained-generation visits`, async () => {
    const raw = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: 2 * count + 1 });
    const held: Array<{ ino: FuseInode; fh: FuseFileHandle }> = [];
    let target: Awaited<ReturnType<typeof openFuseFile>> | undefined;
    try {
      for (let index = 0; index < count; index++) {
        await writeFuseFile(raw, '/f' + index, Uint8Array.of(index));
        const { ino } = await quota.lookup(quota.root, new TextEncoder().encode('f' + index));
        held.push({ ino, fh: await quota.openSnapshot!(ino) });
        // Mutate the backing store directly: admission must revalidate revisions.
        await writeFuseFile(raw, '/f' + index, Uint8Array.of(index + 1));
      }
      await writeFuseFile(raw, '/target', Uint8Array.of(1));
      target = await openFuseFile(quota, '/target', { flag: 'r', access: 'readwrite' });
      const iterate = Array.prototype[Symbol.iterator];
      let visits = 0;
      Array.prototype[Symbol.iterator] = function (this: unknown[]) {
        const iterator = iterate.call(this);
        const next = iterator.next.bind(iterator);
        iterator.next = () => {
          const entry = next();
          const held = entry.value;
          if (!entry.done && held && typeof held === 'object'
            && 'ino' in held && 'generation' in held && 'bytes' in held && typeof held.bytes === 'bigint') visits++;
          return entry;
        };
        return iterator;
      };
      try { await quota.write!(target.ino, target.fh, 0n, Uint8Array.of(2)); }
      finally { Array.prototype[Symbol.iterator] = iterate; }
      assert.ok(visits <= 8 * count, `${visits} retained-generation visits for ${count} old snapshots`);
      for (let index = 0; index < count; index++) {
        const { ino, fh } = held[index]!;
        assert.deepEqual(await quota.read(ino, fh, 0n, 1), Uint8Array.of(index));
      }
      assert.deepEqual(await quota.read(target.ino, target.fh, 0n, 2), Uint8Array.of(2));
      await assert.rejects(quota.append!(target.ino, target.fh, Uint8Array.of(3)), { code: 'ENOSPC' });
      const released = held.pop()!;
      await quota.release(released.ino, released.fh); await quota.forget(released.ino, 1);
      await quota.append!(target.ino, target.fh, Uint8Array.of(3));
      assert.deepEqual(await quota.read(target.ino, target.fh, 0n, 2), Uint8Array.of(2, 3));
    } finally {
      await target?.release();
      for (const { ino, fh } of held) { await quota.release(ino, fh); await quota.forget(ino, 1); }
      await quota.destroy(); await raw.destroy();
    }
  });
}
