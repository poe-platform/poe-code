import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { toByteSource } from '../src/contracts/io.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const maxBytes of [Infinity, 4]) {
  test(`quota publication permits lazy anonymous scratch with total limit ${maxBytes}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const fs = createQuotaFuseFileSystem(raw, { maxBytes, maxFileBytes: 4, maxOpenFiles: 1 });
    const signal = AbortSignal.timeout(300);
    async function* source() {
      const scratch = await fs.createAnonymous!(fs.root, 0o600, { signal });
      try {
        await fs.write!(scratch.ino, scratch.fh, 0n, bytes('AB'), { signal });
        yield await fs.read(scratch.ino, scratch.fh, 0n, 2, { signal });
      } finally {
        await fs.release(scratch.ino, scratch.fh, { discard: true });
        await fs.forget(scratch.ino, 1);
      }
    }
    try {
      const output = await fs.publish!(fs.root, bytes('output'), source(), { expected: null, maxBytes: 4, signal });
      await fs.forget(output.ino, 1);
      assert.deepEqual(await readFuseFile(fs, '/output'), bytes('AB'));
    } finally { await fs.destroy(); await raw.destroy(); }
  });
}

test('lazy sidecar publication and named scratch cleanup share the quota view', async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(raw, { maxBytes: 6, maxOpenFiles: 1 });
  const signal = AbortSignal.timeout(300);
  async function* sidecar() {
    await writeFuseFile(fs, '/scratch', bytes('PNG'), { signal });
    yield await readFuseFile(fs, '/scratch', { signal });
    await fs.unlink!(fs.root, bytes('scratch'), { signal });
  }
  async function* document() {
    const image = await fs.publish!(fs.root, bytes('image'), sidecar(), { expected: null, signal });
    await fs.forget(image.ino, 1);
    yield bytes('XML');
  }
  try {
    const output = await fs.publish!(fs.root, bytes('document'), document(), { expected: null, signal });
    await fs.forget(output.ino, 1);
    assert.deepEqual(await readFuseFile(fs, '/image'), bytes('PNG'));
    assert.deepEqual(await readFuseFile(fs, '/document'), bytes('XML'));
    await assert.rejects(fs.lookup(fs.root, bytes('scratch')), { code: 'ENOENT' });
    await assert.rejects(writeFuseFile(fs, '/overflow', bytes('!')), { code: 'ENOSPC' });
  } finally { await fs.destroy(); await raw.destroy(); }
});

for (const limit of ['open', 'file', 'total', 'publication'] as const) {
  test(`lazy scratch preserves the ${limit} limit and cleans failed output`, async () => {
    const raw = createMemoryFuseFileSystem();
    const fs = createQuotaFuseFileSystem(raw, { maxBytes: 4, maxFileBytes: 4, maxOpenFiles: 1 });
    const signal = AbortSignal.timeout(300);
    let cleaned = false;
    async function* source() {
      const scratch = await fs.createAnonymous!(fs.root, 0o600, { signal });
      try {
        if (limit === 'open') await fs.createAnonymous!(fs.root, 0o600, { signal });
        await fs.write!(scratch.ino, scratch.fh, 0n, bytes(limit === 'file' ? '12345' : limit === 'publication' ? '12' : '1234'), { signal });
        yield bytes(limit === 'publication' ? '12' : '1');
      } finally {
        await fs.release(scratch.ino, scratch.fh, { discard: true });
        await fs.forget(scratch.ino, 1);
        cleaned = true;
      }
    }
    try {
      await assert.rejects(fs.publish!(fs.root, bytes('output'), source(), {
        expected: null, signal, maxBytes: limit === 'publication' ? 1 : 4,
      }), { code: limit === 'open' ? 'EMFILE' : limit === 'file' || limit === 'publication' ? 'EFBIG' : 'ENOSPC' });
      assert.equal(cleaned, true);
      await assert.rejects(fs.lookup(fs.root, bytes('output')), { code: 'ENOENT' });
      await writeFuseFile(fs, '/recovered', bytes('1234'));
    } finally { await fs.destroy(); await raw.destroy(); }
  });
}

test('pending publication bytes stay charged while its producer mutates scratch', async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  const signal = AbortSignal.timeout(300);
  async function* source() {
    yield bytes('1234');
    await assert.rejects(writeFuseFile(fs, '/other', bytes('!'), { signal }), { code: 'ENOSPC' });
  }
  try {
    const entry = await fs.publish!(fs.root, bytes('output'), source(), { expected: null, signal });
    await fs.forget(entry.ino, 1);
    assert.deepEqual(await readFuseFile(fs, '/output'), bytes('1234'));
  } finally { await fs.destroy(); await raw.destroy(); }
});

test('lazy publication preserves a destination created by its producer', async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(raw, { maxBytes: 8 });
  const signal = AbortSignal.timeout(300);
  async function* source() {
    await writeFuseFile(fs, '/output', bytes('race'), { signal });
    yield bytes('lost');
  }
  try {
    await assert.rejects(fs.publish!(fs.root, bytes('output'), source(), { expected: null, signal }), { code: 'EEXIST' });
    assert.deepEqual(await readFuseFile(fs, '/output'), bytes('race'));
  } finally { await fs.destroy(); await raw.destroy(); }
});

for (const cancel of [false, true]) {
  test(`lazy producer cleanup can mutate after ${cancel ? 'cancellation' : 'failure'}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const fs = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('deadlocked')), 300);
    const reason = new Error('producer stopped');
    let cleaned = false;
    async function* source() {
      try {
        await writeFuseFile(fs, '/scratch', bytes('AB'), { signal: controller.signal });
        if (cancel) controller.abort(reason);
        else throw reason;
        yield bytes('AB');
      } finally {
        await fs.unlink!(fs.root, bytes('scratch'));
        cleaned = true;
      }
    }
    try {
      await assert.rejects(fs.publish!(fs.root, bytes('output'), source(), { expected: null, signal: controller.signal }), error => error === reason);
      // Cancellation can return before the producer's asynchronous cleanup.
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(cleaned, true);
      await writeFuseFile(fs, '/recovered', bytes('1234'));
    } finally { clearTimeout(timeout); await fs.destroy(); await raw.destroy(); }
  });
}

test('publication refreshes its census after the producer retires scratch', async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  const signal = AbortSignal.timeout(300);
  async function* source() {
    const scratch = await fs.createAnonymous!(fs.root, 0o600, { signal });
    await fs.write!(scratch.ino, scratch.fh, 0n, bytes('AB'), { signal });
    yield bytes('1');
    await fs.release(scratch.ino, scratch.fh, { discard: true });
    await fs.forget(scratch.ino, 1);
    yield bytes('234');
  }
  try {
    const entry = await fs.publish!(fs.root, bytes('output'), source(), { expected: null, signal });
    await fs.forget(entry.ino, 1);
    assert.deepEqual(await readFuseFile(fs, '/output'), bytes('1234'));
  } finally { await fs.destroy(); await raw.destroy(); }
});

test('destroy cancels a suspended producer without waiting for the mutation queue', async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  async function* source() {
    yield bytes('AB');
    entered();
    await new Promise(() => {});
  }
  const publishing = fs.publish!(fs.root, bytes('output'), source(), { expected: null });
  const rejected = assert.rejects(publishing, { code: 'EBADF' });
  try {
    await started;
    await fs.destroy();
    await rejected;
    await assert.rejects(raw.lookup(raw.root, bytes('output')), { code: 'ENOENT' });
  } finally { await fs.destroy(); await raw.destroy(); }
}, 1000);

test('concurrent publication cannot consume bytes reserved by a suspended producer', async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  async function* source() {
    yield bytes('1234');
    entered();
    await gate;
  }
  const publishing = fs.publish!(fs.root, bytes('output'), source(), { expected: null });
  try {
    await started;
    await assert.rejects(fs.publish!(fs.root, bytes('other'), toByteSource('!'), { expected: null }), { code: 'ENOSPC' });
    resume();
    const entry = await publishing;
    await fs.forget(entry.ino, 1);
    assert.deepEqual(await readFuseFile(fs, '/output'), bytes('1234'));
  } finally { resume(); await publishing.catch(() => {}); await fs.destroy(); await raw.destroy(); }
}, 1000);
