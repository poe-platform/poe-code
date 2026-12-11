import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import type { FuseFileHandle, FuseInode } from '../src/contracts/fuse.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { registerFuseIdentity, resolveFuseIdentity } from '../src/fs/fuse-identity.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const count of [32, 128]) {
  test(`quota acquires ${count} unrelated snapshots with linear revision probes`, async () => {
    const raw = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: count, maxOpenFiles: count });
    const held: Array<{ ino: FuseInode; fh: FuseFileHandle }> = [];
    const getattr = raw.getattr;
    let comparisons = 0;
    try {
      for (let index = 0; index < count; index++) await writeFuseFile(raw, '/f' + index, Uint8Array.of(index));
      raw.getattr = (ino, fh, controls) => {
        if (controls?.expected !== undefined) comparisons++;
        return getattr(ino, fh, controls);
      };
      for (let index = 0; index < count; index++) {
        const { ino } = await quota.lookup(quota.root, bytes('f' + index));
        held.push({ ino, fh: await quota.openSnapshot!(ino) });
      }
      raw.getattr = getattr;
      assert.ok(comparisons >= count, 'every snapshot must validate its live baseline');
      assert.ok(comparisons <= 8 * count, `${comparisons} revision probes for ${count} snapshots`);
      for (let index = 0; index < count; index++) {
        const { ino, fh } = held[index]!;
        assert.deepEqual(await quota.read(ino, fh, 0n, 1), Uint8Array.of(index));
      }
    } finally {
      raw.getattr = getattr;
      for (const { ino, fh } of held) { await quota.release(ino, fh); await quota.forget(ino, 1); }
      await quota.destroy(); await raw.destroy();
    }
  });
}

for (const identity of ['trusted', 'unknown', 'different domains'] as const) {
  test(`quota deduplicates hardlink snapshot generations with ${identity} identities`, async () => {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ upper: raw, lower });
    const backing = identity === 'trusted' ? overlay : new Proxy(overlay, {});
    if (identity === 'different domains') {
      const domains = new Map<FuseInode, object>();
      const sameInode = backing.sameInode!;
      registerFuseIdentity(backing, async (ino, controls) => {
        const resolved = await resolveFuseIdentity(overlay, ino, controls);
        if (!domains.has(ino)) domains.set(ino, {});
        return resolved && { domain: domains.get(ino)!, node: resolved.node };
      });
      backing.sameInode = sameInode;
    }
    const quota = createQuotaFuseFileSystem(backing, { maxBytes: 6, maxOpenFiles: 4 });
    try {
      await writeFuseFile(raw, '/file', bytes('ab'));
      const file = await quota.lookup(quota.root, bytes('file'));
      const alias = await quota.link!(file.ino, quota.root, bytes('alias'));
      assert.notEqual(file.ino, alias.ino, 'distinct opaque tokens may alias');
      const first = await quota.openSnapshot!(file.ino);
      const second = await quota.openSnapshot!(alias.ino);
      const third = await quota.openSnapshot!(file.ino);
      const writer = await quota.open(file.ino, { access: 'write' });
      await quota.write!(file.ino, writer, 0n, bytes('cd'));
      await quota.release(file.ino, writer);
      await assert.rejects(writeFuseFile(quota, '/extra', bytes('!')), { code: 'ENOSPC' });
      for (const [ino, fh] of [[file.ino, first], [alias.ino, second], [file.ino, third]] as const) {
        assert.deepEqual(await quota.read(ino, fh, 0n, 2), bytes('ab'));
        await quota.release(ino, fh);
      }
      await writeFuseFile(quota, '/extra', bytes('!'));
      await quota.forget(file.ino, 1); await quota.forget(alias.ino, 1);
    } finally { await quota.destroy(); await overlay.destroy(); await raw.destroy(); await lower.destroy(); }
  });
}

for (const cancelled of [false, true]) {
  test(`quota removes ${cancelled ? 'cancelled' : 'released'} snapshots from generation candidates`, async () => {
    const raw = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: 2, maxOpenFiles: 1 });
    const getattr = raw.getattr;
    try {
      await writeFuseFile(raw, '/file', bytes('ab'));
      const { ino } = await quota.lookup(quota.root, bytes('file'));
      if (cancelled) {
        const controller = new AbortController(), reason = new Error('cancel baseline validation');
        raw.getattr = (node, fh, controls) => {
          if (fh === undefined && controls?.expected !== undefined) controller.abort(reason);
          return getattr(node, fh, controls);
        };
        await assert.rejects(quota.openSnapshot!(ino, { signal: controller.signal }), error => error === reason);
      } else {
        const fh = await quota.openSnapshot!(ino);
        await assert.rejects(quota.openSnapshot!(ino), { code: 'EMFILE' });
        await quota.release(ino, fh);
      }
      let comparisons = 0;
      raw.getattr = (node, fh, controls) => {
        if (controls?.expected !== undefined) comparisons++;
        return getattr(node, fh, controls);
      };
      const fh = await quota.openSnapshot!(ino);
      assert.equal(comparisons, 1, 'only live baseline validation remains after cleanup');
      assert.deepEqual(await quota.read(ino, fh, 0n, 2), bytes('ab'));
      await quota.release(ino, fh); await quota.forget(ino, 1);
    } finally { raw.getattr = getattr; await quota.destroy(); await raw.destroy(); }
  });
}

for (const count of [32, 256]) {
  test(`quota acquires ${count} clean snapshots without revisiting all private handles`, async () => {
    const raw = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: 1 });
    const handles: FuseFileHandle[] = [];
    await writeFuseFile(raw, '/file', bytes('x'));
    const { ino } = await quota.lookup(quota.root, bytes('file'));
    const iterate = Map.prototype[Symbol.iterator];
    let visits = 0;
    const spy = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
      const iterator = iterate.call(this);
      const next = iterator.next.bind(iterator);
      iterator.next = () => {
        const entry = next();
        if (!entry.done) {
          const held = entry.value[1];
          if (held && typeof held === 'object' && 'baseline' in held && 'generation' in held) visits++;
        }
        return entry;
      };
      return iterator;
    });
    try {
      for (let index = 0; index < count; index++) handles.push(await quota.openSnapshot!(ino));
      spy.mockRestore();
      assert.ok(visits <= count * 8, `${visits} private handle visits for ${count} clean snapshots`);
      for (const fh of handles) assert.deepEqual(await quota.read(ino, fh, 0n, 1), bytes('x'));
    } finally {
      spy.mockRestore();
      for (const fh of handles) await quota.release(ino, fh);
      await quota.forget(ino, 1);
      await quota.destroy(); await raw.destroy();
    }
  });
}
