import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createWebDavFuseFileSystem } from '../src/fs/webdav/webdav.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { resolveFuseIdentity } from '../src/fs/fuse-identity.js';
import { readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { MockDav } from './migration/fs/webdav/mock.js';
import { withLoopbackDav } from './migration/fs/webdav/property-fixture.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const maxBytes of [undefined, Infinity, 1152]) for (const lazy of [false, true]) {
  test(`HTTP WebDAV ${lazy ? 'lazy scratch' : 'write'} with quota ${maxBytes}`, async () => {
    const mock = new MockDav();
    await withLoopbackDav(mock.fetch, async baseUrl => {
      vi.unstubAllGlobals();
      const raw = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
      const fs = maxBytes === undefined ? raw : createQuotaFuseFileSystem(raw, { maxBytes, maxFileBytes: 1152, maxOpenFiles: 32 });
      async function* source() {
        await writeFuseFile(fs, '/scratch', bytes('123'));
        try { yield await readFuseFile(fs, '/scratch'); }
        finally { await fs.unlink!(fs.root, bytes('scratch')); }
      }
      try {
        if (lazy) {
          const entry = await fs.publish!(fs.root, bytes('output'), source(), { expected: null });
          await fs.forget(entry.ino, 1);
        } else await writeFuseFile(fs, '/output', bytes('123'));
        assert.deepEqual(await readFuseFile(fs, '/output'), bytes('123'));
        assert.deepEqual([...mock.files.keys()], ['/', '/output']);
      } finally { await fs.destroy(); if (fs !== raw) await raw.destroy(); }
    });
  });
}

for (const existing of [0, 2, 4]) for (const scoped of [false, true]) for (const flag of ['w', 'wx', 'a', 'ax'] as const) for (const flush of [false, true]) {
  test(`finite WebDAV quota ${flag}, scoped=${scoped}, flush=${flush}, existing=${existing}`, async () => {
    const mock = new MockDav();
    for (let i = 0; i < existing; i++) mock.files.set(`/existing${i}`, Uint8Array.of(i));
    const raw = createWebDavFuseFileSystem({ baseUrl: 'https://example.test/dav/', fetch: mock.fetch });
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: existing + 3, maxFileBytes: 4, maxOpenFiles: 1 });
    const fs = scoped ? scopeFuseFileSystem(quota, () => {}, new AbortController().signal) : quota;
    try {
      const entry = await fs.create!(fs.root, bytes('file'), { flag, access: 'write', writeOperation: flag.startsWith('a') ? 'append' : 'write' });
      assert.equal(await resolveFuseIdentity(fs, entry.ino, {}), undefined);
      if (flag.startsWith('a')) await fs.append!(entry.ino, entry.fh, bytes('123'));
      else await fs.write!(entry.ino, entry.fh, 0n, bytes('123'));
      assert.deepEqual([...mock.files.keys()], ['/', ...Array.from({ length: existing }, (_, i) => `/existing${i}`)]);
      await assert.rejects(fs.write!(entry.ino, entry.fh, 3n, bytes('4')), { code: 'ENOSPC' });
      await assert.rejects(fs.write!(entry.ino, entry.fh, 3n, bytes('45')), { code: 'EFBIG' });
      if (flush) {
        await fs.flush!(entry.ino, entry.fh);
        assert.ok(await resolveFuseIdentity(fs, entry.ino, {}));
        await assert.rejects(fs.append!(entry.ino, entry.fh, bytes('4')), { code: 'ENOSPC' });
      }
      await fs.release(entry.ino, entry.fh);
      await fs.forget(entry.ino, 1);
      assert.deepEqual(await readFuseFile(fs, '/file'), bytes('123'));
      await fs.unlink!(fs.root, bytes('file'));
      await writeFuseFile(fs, '/reuse', bytes('123'));
      assert.deepEqual(mock.files.get('/reuse'), bytes('123'));
      for (let i = 0; i < existing; i++) assert.deepEqual(mock.files.get(`/existing${i}`), Uint8Array.of(i));
    } finally { await fs.destroy(); if (scoped) await quota.destroy(); await raw.destroy(); }
  });
}

for (const existing of [0, 4]) for (const failure of ['discard', 'quota', 'file', 'conflict'] as const) {
  test(`WebDAV staged ${failure} cleanup restores exact quota with ${existing} existing files`, async () => {
    const mock = new MockDav();
    for (let i = 0; i < existing; i++) mock.files.set(`/existing${i}`, Uint8Array.of(i));
    const raw = createWebDavFuseFileSystem({ baseUrl: 'https://example.test/dav/', fetch: mock.fetch });
    const fs = createQuotaFuseFileSystem(raw, { maxBytes: existing + 3, maxFileBytes: 4, maxOpenFiles: 1 });
    try {
      if (failure === 'quota' || failure === 'file') {
        await assert.rejects(writeFuseFile(fs, '/failed', bytes(failure === 'quota' ? '1234' : '12345')), { code: failure === 'quota' ? 'ENOSPC' : 'EFBIG' });
      } else {
        const entry = await fs.create!(fs.root, bytes('failed'), { flag: 'wx', access: 'write', writeOperation: 'write' });
        await fs.write!(entry.ino, entry.fh, 0n, bytes('123'));
        if (failure === 'conflict') {
          mock.files.set('/failed', bytes('race'));
          await assert.rejects(fs.release(entry.ino, entry.fh), { code: 'EEXIST' });
          assert.deepEqual(mock.files.get('/failed'), bytes('race'));
          mock.files.delete('/failed');
        } else await fs.release(entry.ino, entry.fh, { discard: true });
        await fs.forget(entry.ino, 1);
      }
      assert.deepEqual([...mock.files.keys()], ['/', ...Array.from({ length: existing }, (_, i) => `/existing${i}`)]);
      await writeFuseFile(fs, '/reuse', bytes('123'));
      assert.deepEqual(mock.files.get('/reuse'), bytes('123'));
      for (let i = 0; i < existing; i++) assert.deepEqual(mock.files.get(`/existing${i}`), Uint8Array.of(i));
    } finally { await fs.destroy(); await raw.destroy(); }
  });
}

test('missing published WebDAV resources still fail identity resolution', async () => {
  const mock = new MockDav();
  mock.files.set('/file', bytes('123'));
  const fs = createWebDavFuseFileSystem({ baseUrl: 'https://example.test/dav/', fetch: mock.fetch });
  try {
    const entry = await fs.lookup(fs.root, bytes('file'));
    mock.files.delete('/file');
    await assert.rejects(resolveFuseIdentity(fs, entry.ino, {}), { code: 'EAGAIN' });
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); }
});

for (const failure of ['upload', 'producer'] as const) {
  test(`WebDAV lazy ${failure} failure leaves quota reusable`, async () => {
    const mock = new MockDav();
    const raw = createWebDavFuseFileSystem({ baseUrl: 'https://example.test/dav/', requestStreamSupport: true, fetch: async (url, init) => {
      if (failure === 'upload' && init.method === 'PUT' && new URL(url).pathname.endsWith('/scratch')) {
        return new Response(null, { status: 500 });
      }
      return mock.fetch(url, init);
    } });
    const fs = createQuotaFuseFileSystem(raw, { maxBytes: 6, maxFileBytes: 6, maxOpenFiles: 1 });
    const stopped = new Error('producer stopped');
    async function* source() {
      await writeFuseFile(fs, '/scratch', bytes('123'));
      try { yield bytes('123'); throw stopped; }
      finally { await fs.unlink!(fs.root, bytes('scratch')); }
    }
    try {
      await assert.rejects(fs.publish!(fs.root, bytes('output'), source(), { expected: null }),
        { code: 'EIO', ...(failure === 'producer' ? { cause: stopped } : {}) });
      assert.deepEqual([...mock.files.keys()], ['/']);
      await writeFuseFile(fs, '/reuse', bytes('123456'));
      assert.deepEqual(mock.files.get('/reuse'), bytes('123456'));
    } finally { await fs.destroy(); await raw.destroy(); }
  });
}

for (const existing of [1, 2, 4]) for (const mode of ['raw', 'infinite', 'finite', 'atomic'] as const) {
  test(`HTTP WebDAV ${mode} create fits beside ${existing} existing files`, async () => {
    const mock = new MockDav();
    for (let i = 0; i < existing; i++) mock.files.set(`/existing${i}`, Uint8Array.of(i));
    await withLoopbackDav(mock.fetch, async baseUrl => {
      vi.unstubAllGlobals();
      const raw = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
      const fs = mode === 'raw' ? raw : createQuotaFuseFileSystem(raw, {
        maxBytes: mode === 'infinite' ? Infinity : existing + 1, maxFileBytes: existing + 1,
      });
      try {
        if (mode === 'atomic') {
          async function* source() { yield Uint8Array.of(42); }
          const entry = await fs.publish!(fs.root, bytes('new'), source(), { expected: null });
          await fs.forget(entry.ino, 1);
        } else await writeFuseFile(fs, '/new', Uint8Array.of(42));
        assert.deepEqual(await readFuseFile(fs, '/new'), Uint8Array.of(42));
        for (let i = 0; i < existing; i++) assert.deepEqual(await readFuseFile(fs, `/existing${i}`), Uint8Array.of(i));
        assert.equal(mock.files.size, existing + 2);
      } finally { await fs.destroy(); if (fs !== raw) await raw.destroy(); }
    });
  });
}
