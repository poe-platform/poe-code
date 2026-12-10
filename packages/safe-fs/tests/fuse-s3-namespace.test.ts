import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { createS3NamespaceFileSystem } from '../src/fs/s3/namespace.js';
import { MockS3Client } from '../src/fs/s3/mock.js';
import { readFuseFile, resolveFusePath, statFusePath } from '../src/fs/fuse-runtime.js';
import { toByteSource } from '../src/contracts/io.js';
import { PythonFileSystem } from '../src/python/filesystem.js';

const bytes = (value: string) => new TextEncoder().encode(value);

async function fixture(limits = {}) {
  const client = new MockS3Client({ buckets: ['bucket'] });
  const options = { client, bucket: 'bucket', key: 'manifest', ...limits };
  const fs = await createS3NamespaceFileSystem(options);
  return { client, fs, core: fs, options };
}

test('manifest FUSE streams without consulting the legacy filesystem facade', async () => {
  const { fs, core, options } = await fixture();
  assert.equal('readFile' in fs, false);
  await core.publish!(core.root, bytes('file'), (async function* () { yield bytes('abc'); yield bytes('def'); })(), { expected: null });
  assert.deepEqual(await readFuseFile(core, '/file'), bytes('abcdef'));
  const peer = await createS3NamespaceFileSystem(options);
  assert.deepEqual(await readFuseFile(peer, '/file'), bytes('abcdef'));
  await core.destroy();
  await peer.destroy();
});

test('manifest FUSE retains inode authority across parent rename, unlink and replacement', async () => {
  const { core } = await fixture();
  const directory = await core.mkdir!(core.root, bytes('dir'), 0o755);
  const file = await core.create!(directory.ino, bytes('file'), { flag: 'wx', access: 'readwrite' });
  await core.write!(file.ino, file.fh, 0n, bytes('old'));
  await core.rename!(core.root, bytes('dir'), core.root, bytes('moved'));
  assert.equal((await core.lookup(directory.ino, bytes('file'))).ino, file.ino);
  await core.unlink!(directory.ino, bytes('file'));
  await core.create!(directory.ino, bytes('file'), { flag: 'wx' });
  assert.deepEqual(await core.read(file.ino, file.fh, 0n, 20), bytes('old'));
  assert.equal((await core.getattr(file.ino, file.fh)).nlink, 0n);
  assert.deepEqual(await core.append!(file.ino, file.fh, bytes('!')), { count: 1, position: 4n });
  assert.deepEqual(await readFuseFile(core, '/moved/file'), new Uint8Array());
  await core.destroy();
});

test('manifest FUSE publication compares revisions atomically and preserves old handles', async () => {
  const { core } = await fixture();
  const first = await core.publish!(core.root, bytes('file'), toByteSource('old'), { expected: null });
  const fh = await core.open(first.ino);
  const second = await core.publish!(core.root, bytes('file'), toByteSource('new'), { expected: first.attr.revision! });
  assert.notEqual(second.ino, first.ino);
  await assert.rejects(core.publish!(core.root, bytes('file'), toByteSource('bad'), { expected: first.attr.revision! }), { code: 'EAGAIN' });
  await assert.rejects(core.unlink!(core.root, bytes('file'), { expected: first.attr.revision! }), { code: 'EAGAIN' });
  assert.deepEqual(await core.read(first.ino, fh, 0n, 9), bytes('old'));
  assert.deepEqual(await readFuseFile(core, '/file'), bytes('new'));
  await core.destroy();
});

test('manifest FUSE keeps anonymous files private and cleanup owns only its retained tree', async () => {
  const { core, options } = await fixture();
  const directory = await core.mkdir!(core.root, bytes('cache'), 0o700, { ownCleanup: true });
  assert.ok(directory.cleanup);
  const scratch = await core.createAnonymous!(directory.ino, 0o600);
  await core.write!(scratch.ino, scratch.fh, 0n, bytes('private'));
  assert.deepEqual(await core.read(scratch.ino, scratch.fh, 0n, 99), bytes('private'));
  const peer = (await createS3NamespaceFileSystem(options));
  const dh = await peer.opendir((await peer.lookup(peer.root, bytes('cache'))).ino);
  const peerDirectory = await peer.lookup(peer.root, bytes('cache'));
  assert.deepEqual((await peer.readdir(peerDirectory.ino, dh, 0n, 10)).entries, []);
  await core.destroy();
  await directory.cleanup.remove();
  await assert.rejects(peer.lookup(peer.root, bytes('cache')), { code: 'ENOENT' });
  await peer.destroy();
});

test('manifest FUSE atomically checks companion entries and removes them with publication', async () => {
  const { core } = await fixture();
  const file = await core.publish!(core.root, bytes('db'), toByteSource('old'), { expected: null });
  const journal = await core.publish!(core.root, bytes('journal'), toByteSource('recovery'), { expected: null });
  const absent = { parent: core.root, name: bytes('wal'), expected: null };
  await core.checkEntries!({ entries: [absent] });
  const journalGuard = { parent: core.root, name: bytes('journal'), expected: journal.attr.revision! };
  await core.publish!(core.root, bytes('db'), toByteSource('new'), { expected: file.attr.revision!, entries: [absent], remove: [journalGuard] });
  await assert.rejects(core.lookup(core.root, bytes('journal')), { code: 'ENOENT' });
  assert.deepEqual(await readFuseFile(core, '/db'), bytes('new'));
  await core.publish!(core.root, bytes('wal'), toByteSource('busy'), { expected: null });
  await assert.rejects(core.checkEntries!({ entries: [absent] }), { code: 'EAGAIN' });
  await core.destroy();
});

test('manifest FUSE concurrent clients append with CAS and return each committed position', async () => {
  const { core, options } = await fixture();
  const file = await core.create!(core.root, bytes('file'), { flag: 'wx', access: 'readwrite' });
  const peer = (await createS3NamespaceFileSystem(options));
  const entry = await peer.lookup(peer.root, bytes('file'));
  const fh = await peer.open(entry.ino, { access: 'readwrite' });
  const receipts = await Promise.all([core.append!(file.ino, file.fh, bytes('aaa')), peer.append!(entry.ino, fh, bytes('bbb'))]);
  assert.deepEqual(receipts.map(value => value.position).sort(), [3n, 6n]);
  assert.equal((await readFuseFile(core, '/file')).length, 6);
  await core.destroy(); await peer.destroy();
});

test('manifest FUSE directory paging retains independent handles and validates ownership', async () => {
  const { core } = await fixture();
  await core.mkdir!(core.root, bytes('one'), 0o755);
  await core.mkdir!(core.root, bytes('two'), 0o755);
  const first = await core.opendir(core.root), second = await core.opendir(core.root);
  assert.deepEqual(await core.readdir(core.root, first, 0n, 0), { entries: [], eof: false });
  const page = await core.readdir(core.root, first, 0n, 1);
  assert.equal(page.entries.length, 1);
  assert.equal((await core.readdir(core.root, second, 0n, 1)).entries[0]!.nextOffset, page.entries[0]!.nextOffset);
  assert.equal((await core.readdir(core.root, first, page.entries[0]!.nextOffset, 10)).entries.length, 1);
  await core.releasedir(core.root, first);
  await assert.rejects(core.readdir(core.root, first, 0n, 1), { code: 'EBADF' });
  await core.destroy();
  await assert.rejects(core.getattr(core.root), { code: 'EBADF' });
});

test('manifest FUSE validates limits before publishing and keeps committed receipts after cancellation', async () => {
  const { client, core } = await fixture({ maxFileBytes: 4, maxOpenFiles: 1 });
  const file = await core.create!(core.root, bytes('file'), { flag: 'wx', access: 'readwrite' });
  await assert.rejects(core.create!(core.root, bytes('extra'), { flag: 'wx' }), { code: 'EMFILE' });
  await assert.rejects(core.lookup(core.root, bytes('extra')), { code: 'ENOENT' });
  await assert.rejects(core.write!(file.ino, file.fh, 0n, bytes('large')), { code: 'EFBIG' });
  const controller = new AbortController();
  const put = client.putObject.bind(client);
  vi.spyOn(client, 'putObject').mockImplementationOnce(async (...args) => { const result = await put(...args); controller.abort(false); return result; });
  assert.equal(await core.write!(file.ino, file.fh, 0n, bytes('done'), { signal: controller.signal }), 4);
  assert.deepEqual(await core.read(file.ino, file.fh, 0n, 4), bytes('done'));
  await core.release(file.ino, file.fh);
  await assert.rejects(core.seekEnd!(file.ino, file.fh), { code: 'EBADF' });
  const resolved = await resolveFusePath(core, '/file');
  await resolved.forget();
  await core.destroy();
});

test('manifest FUSE release drains an admitted read and destruction drains publication', async () => {
  const { client, core } = await fixture();
  const file = await core.create!(core.root, bytes('file'), { flag: 'wx', access: 'readwrite' });
  await core.write!(file.ino, file.fh, 0n, bytes('x'));
  let entered!: () => void, resume!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const get = client.getObjectStream.bind(client);
  vi.spyOn(client, 'getObjectStream').mockImplementationOnce(async (...args) => { entered(); await gate; return get(...args); });
  const reading = core.read(file.ino, file.fh, 0n, 1);
  await ready;
  let released = false;
  const release = core.release(file.ino, file.fh).then(() => { released = true; });
  await Promise.resolve(); assert.equal(released, false);
  resume();
  assert.deepEqual(await reading, bytes('x'));
  await release;
  let producing!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { producing = resolve; });
  const sourceGate = new Promise<void>(resolve => { finish = resolve; });
  const publishing = core.publish!(core.root, bytes('other'), (async function* () { producing(); await sourceGate; yield bytes('y'); })(), { expected: null });
  await started;
  let destroyed = false;
  const destruction = core.destroy().then(() => { destroyed = true; });
  await Promise.resolve(); assert.equal(destroyed, false);
  finish(); await publishing; await destruction;
});

test('manifest FUSE keeps a closing handle charged until its admitted reads settle', async () => {
  const { client, core } = await fixture({ maxOpenFiles: 1 });
  const file = await core.create!(core.root, bytes('file'), { flag: 'wx', access: 'readwrite' });
  await core.write!(file.ino, file.fh, 0n, bytes('x'));
  let entered!: () => void, resume!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const get = client.getObjectStream.bind(client);
  vi.spyOn(client, 'getObjectStream').mockImplementationOnce(async (...args) => { entered(); await gate; return get(...args); });
  const reading = core.read(file.ino, file.fh, 0n, 1);
  await ready;
  const release = core.release(file.ino, file.fh);
  try {
    await assert.rejects(core.read(file.ino, file.fh, 0n, 1), { code: 'EBADF' });
    await assert.rejects(core.open(file.ino), { code: 'EMFILE' });
    await assert.rejects(core.create!(core.root, bytes('other'), { flag: 'wx' }), { code: 'EMFILE' });
    await assert.rejects(core.lookup(core.root, bytes('other')), { code: 'ENOENT' });
  } finally { resume(); await reading; await release; }
  const reopened = await core.open(file.ino);
  await core.release(file.ino, reopened);
  await core.destroy();
});

test('manifest FUSE zero-length writes do not extend files and publication captures admission options', async () => {
  const { core } = await fixture();
  const file = await core.create!(core.root, bytes('file'), { flag: 'wx', access: 'readwrite' });
  await core.write!(file.ino, file.fh, 100n, new Uint8Array());
  assert.equal((await core.getattr(file.ino, file.fh)).size, 0n);
  const settings = { expected: file.attr.revision! as typeof file.attr.revision | null };
  const publication = core.publish!(core.root, bytes('file'), (async function* () {
    settings.expected = null;
    yield bytes('new');
  })(), settings as { expected: NonNullable<typeof file.attr.revision> | null });
  await publication;
  assert.deepEqual(await readFuseFile(core, '/file'), bytes('new'));
  await core.destroy();
});

test('manifest native handles reject oversized reads before acquisition and after remote growth', async () => {
  const { core, options } = await fixture({ maxFileBytes: 3 });
  const peer = await createS3NamespaceFileSystem({ ...options, maxFileBytes: Infinity });
  const file = await peer.publish!(peer.root, bytes('file'), toByteSource('old'), { expected: null });
  const entry = await core.lookup(core.root, bytes('file'));
  const fh = await core.open(entry.ino);
  const writer = await peer.open(file.ino, { access: 'write' });
  await peer.write!(file.ino, writer, 3n, bytes('!'));
  await assert.rejects(core.open(entry.ino), { code: 'EFBIG' });
  await assert.rejects(core.create!(core.root, bytes('file'), { flag: 'a' }), { code: 'EFBIG' });
  await assert.rejects(core.read(entry.ino, fh, 0n, 1), { code: 'EFBIG' });
  await core.destroy(); await peer.destroy();
});

test('manifest native publication keeps staging charged while its conditional PUT is pending', async () => {
  const { client, core } = await fixture({ chunkBytes: 2, maxStagedBytes: 2 });
  let entered!: () => void, resume!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const put = client.putObject.bind(client);
  vi.spyOn(client, 'putObject').mockImplementationOnce(async (...args) => { entered(); await gate; return put(...args); });
  const first = core.publish!(core.root, bytes('first'), toByteSource('ab'), { expected: null });
  await ready;
  try {
    await assert.rejects(core.publish!(core.root, bytes('other'), toByteSource('cd'), { expected: null }), { code: 'ENOSPC' });
  } finally { resume(); await first; }
  await core.publish!(core.root, bytes('other'), toByteSource('cd'), { expected: null });
  await core.destroy();
});

test.each(['throw', 'abort'] as const)('manifest publication releases charged pages after source %s', async failure => {
  const { core } = await fixture({ chunkBytes: 2, maxStagedPages: 1 });
  const reason = new Error('source failed');
  const controller = new AbortController();
  await assert.rejects(core.publish!(core.root, bytes('failed'), (async function* () {
    yield bytes('ab');
    if (failure === 'abort') controller.abort(reason);
    else throw reason;
  })(), { expected: null, signal: controller.signal }), error => error === reason);
  await assert.rejects(core.lookup(core.root, bytes('failed')), { code: 'ENOENT' });
  await core.publish!(core.root, bytes('other'), toByteSource('cd'), { expected: null });
  await core.destroy();
});

test.each(['write', 'append', 'resize', 'publish'] as const)('manifest native %s distinguishes namespace from per-file exhaustion', async operation => {
  for (const [limits, code] of [[{ maxBytes: 2, maxFileBytes: 3 }, 'ENOSPC'], [{ maxBytes: 3, maxFileBytes: 2 }, 'EFBIG']] as const) {
    const { core } = await fixture(limits);
    const file = await core.create!(core.root, bytes('file'), { flag: 'wx', access: 'readwrite' });
    const action = operation === 'write' ? core.write!(file.ino, file.fh, 0n, bytes('abc'))
      : operation === 'append' ? core.append!(file.ino, file.fh, bytes('abc'))
      : operation === 'resize' ? core.setattr!(file.ino, { size: 3n }, file.fh)
      : core.publish!(core.root, bytes('other'), toByteSource('abc'), { expected: null });
    await assert.rejects(action, { code });
    assert.equal((await core.getattr(file.ino)).size, 0n);
    await core.destroy();
  }
});

test('manifest native factory snapshots lazy admission limits', async () => {
  const client = new MockS3Client({ buckets: ['bucket'] });
  const options = { client, bucket: 'bucket', key: 'manifest', chunkBytes: 2, maxOpenFiles: 1, maxStagedPages: 1 };
  const core = await createS3NamespaceFileSystem(options);
  options.maxOpenFiles = options.maxStagedPages = Infinity;
  const file = await core.create!(core.root, bytes('file'), { flag: 'wx' });
  await assert.rejects(core.open(file.ino), { code: 'EMFILE' });
  await assert.rejects(core.publish!(core.root, bytes('other'), toByteSource('abc'), { expected: null }), { code: 'ENOSPC' });
  await core.destroy();
});

test('manifest native publication charges shared staging pages until commit and releases failures', async () => {
  const { core } = await fixture({ chunkBytes: 2, maxStagedPages: 1 });
  let entered!: () => void, resume!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const first = core.publish!(core.root, bytes('first'), (async function* () {
    yield bytes('ab'); entered(); await gate;
  })(), { expected: null });
  await ready;
  try {
    await assert.rejects(core.publish!(core.root, bytes('other'), toByteSource('c'), { expected: null }), { code: 'ENOSPC' });
  } finally { resume(); await first; }
  await assert.rejects(core.publish!(core.root, bytes('large'), toByteSource('abc'), { expected: null }), { code: 'ENOSPC' });
  await core.publish!(core.root, bytes('other'), toByteSource('cd'), { expected: null });
  assert.deepEqual(await readFuseFile(core, '/other'), bytes('cd'));
  await core.destroy();
});

test.each([0, 0o700, 0o755, 0o2777])('manifest exact mkdir persists Python mode %s in every publication', async mode => {
  const { client, core, options } = await fixture();
  const python = new PythonFileSystem(core, { cwd: '/' });
  const put = vi.spyOn(client, 'putObject');
  try {
    await python.dispatch({ op: 'mkdir', args: ['/directory', { mode, exactMode: true }] });
    for (const [request] of put.mock.calls) {
      const manifest = JSON.parse(new TextDecoder().decode(request.Body));
      assert.equal(manifest.nodes['/directory'].mode, mode);
    }
    const peer = await createS3NamespaceFileSystem(options);
    try {
      const stat = await statFusePath(peer, '/directory');
      assert.equal(stat.mode! & 0o7777, mode);
      assert.equal(stat.permissions, false);
    } finally { await peer.destroy(); }
  } finally { await python.close(); await core.destroy(); }
});

test('manifest mode restoration survives cancellation, forget and rename without touching a replacement', async () => {
  const { core } = await fixture();
  const controller = new AbortController();
  const created = await core.mkdir!(core.root, bytes('directory'), 0o750, { restoreMode: 0o550, signal: controller.signal });
  assert.ok(created.modeRestore);
  await core.forget(created.ino, 1);
  await core.rename!(core.root, bytes('directory'), core.root, bytes('moved'));
  await core.mkdir!(core.root, bytes('directory'), 0o700);
  controller.abort(false);
  const restoring = created.modeRestore.restore();
  assert.equal(created.modeRestore.restore(), restoring);
  await restoring;
  assert.equal((await statFusePath(core, '/moved')).mode! & 0o7777, 0o550);
  assert.equal((await statFusePath(core, '/directory')).mode! & 0o7777, 0o700);
  await core.destroy();
});

test('manifest mode restoration revalidates retained ancestors before changing the mode', async () => {
  const { core } = await fixture();
  const parent = await core.mkdir!(core.root, bytes('allowed'), 0o700);
  const created = await core.mkdir!(parent.ino, bytes('directory'), 0o750, {
    restoreMode: 0o550, ancestors: [{ parent: core.root, name: bytes('allowed'), ino: parent.ino }],
  });
  assert.ok(created.modeRestore);
  await core.forget(parent.ino, 1);
  await core.rename!(core.root, bytes('allowed'), core.root, bytes('moved'));
  await core.mkdir!(core.root, bytes('allowed'), 0o700);
  await assert.rejects(created.modeRestore.restore(), { code: 'EAGAIN' });
  assert.equal((await statFusePath(core, '/moved/directory')).mode! & 0o7777, 0o750);
  await core.destroy();
});

test('manifest mode restoration destruction preserves foreign modes and drains other receipts', async () => {
  const { client, core, options } = await fixture();
  const changed = await core.mkdir!(core.root, bytes('changed'), 0o750, { restoreMode: 0o550 });
  const untouched = await core.mkdir!(core.root, bytes('untouched'), 0o750, { restoreMode: 0o500 });
  assert.ok(changed.modeRestore);
  assert.ok(untouched.modeRestore);
  const response = await client.getObject({ Bucket: 'bucket', Key: 'manifest' });
  assert.ok(response.Body instanceof Uint8Array);
  const manifest = JSON.parse(new TextDecoder().decode(response.Body));
  manifest.nodes['/changed'].mode = 0o700;
  manifest.nodes['/changed'].revision++;
  await client.putObject({ Bucket: 'bucket', Key: 'manifest', IfMatch: response.ETag!, Body: bytes(JSON.stringify(manifest)) });
  await assert.rejects(core.destroy(), { code: 'EAGAIN' });
  await assert.rejects(changed.modeRestore.restore(), { code: 'EAGAIN' });
  await untouched.modeRestore.restore();
  const peer = await createS3NamespaceFileSystem(options);
  try {
    assert.equal((await statFusePath(peer, '/changed')).mode! & 0o7777, 0o700);
    assert.equal((await statFusePath(peer, '/untouched')).mode! & 0o7777, 0o500);
  } finally { await peer.destroy(); }
});

test.each([-1, 0o10000, 1.5, NaN])('manifest mode restoration rejects invalid mode %s before publication', async restoreMode => {
  const { client, core } = await fixture();
  const put = vi.spyOn(client, 'putObject');
  await assert.rejects(core.mkdir!(core.root, bytes('directory'), 0o750, { restoreMode }), { code: 'EINVAL' });
  assert.equal(put.mock.calls.length, 0);
  await assert.rejects(core.lookup(core.root, bytes('directory')), { code: 'ENOENT' });
  await core.destroy();
});
