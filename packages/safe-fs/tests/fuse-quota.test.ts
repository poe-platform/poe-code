import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createMemoryFileSystem } from '../src/fs/memory/index.js';
import { withFileSystemQuota } from '../src/fs/quota/index.js';
import { readFuseFile, readFuseFileStream, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { toByteSource } from '../src/contracts/io.js';

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture(maxBytes: number) {
  const raw = createMemoryFileSystem();
  const core = withFileSystemQuota(raw, { maxBytes }).fuse!;
  return { raw, core };
}

test('quota FUSE writes through retained authority and charges hardlink aliases', async () => {
  const { raw, core } = fixture(6);
  for (const name of ['stat', 'lstat', 'readdir', 'writeFile', 'open'] as const) Object.defineProperty(raw, name, { value() { throw new Error('legacy facade called'); } });
  await writeFuseFile(core, '/file', bytes('abc'));
  const file = await core.lookup(core.root, bytes('file'));
  const alias = await core.link!(file.ino, core.root, bytes('alias'));
  const fh = await core.open(file.ino, { access: 'readwrite' });
  await assert.rejects(core.append!(file.ino, fh, bytes('!')), { code: 'ENOSPC' });
  await core.unlink!(core.root, bytes('alias'));
  await core.forget(alias.ino, 1);
  await core.append!(file.ino, fh, bytes('!'));
  assert.deepEqual(await readFuseFile(core, '/file'), bytes('abc!'));
  await core.destroy();
});

test('quota FUSE accounts unlinked and anonymous retained data until final release', async () => {
  const { core } = fixture(4);
  const file = await core.createAnonymous!(core.root, 0o600);
  await core.write!(file.ino, file.fh, 0n, bytes('1234'));
  await core.forget(file.ino, 1);
  await assert.rejects(writeFuseFile(core, '/new', bytes('x')), { code: 'ENOSPC' });
  await core.release(file.ino, file.fh);
  await writeFuseFile(core, '/new', bytes('1234'));
  const retained = await core.lookup(core.root, bytes('new'));
  await core.unlink!(core.root, bytes('new'));
  await assert.rejects(writeFuseFile(core, '/other', bytes('x')), { code: 'ENOSPC' });
  await core.forget(retained.ino, 1);
  await writeFuseFile(core, '/other', bytes('x'));
  await core.destroy();
});

test('quota FUSE publication bounds producers and leaves old data on failure', async () => {
  const { core } = fixture(4);
  const first = await core.publish!(core.root, bytes('file'), toByteSource('1234'), { expected: null });
  await core.forget(first.ino, 1);
  const current = await core.lookup(core.root, bytes('file'));
  await assert.rejects(core.publish!(core.root, bytes('file'), toByteSource('12345'), { expected: current.attr.revision! }), { code: 'ENOSPC' });
  assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
  await core.forget(current.ino, 1);
  const replaced = await core.publish!(core.root, bytes('file'), toByteSource('ab'), { expected: current.attr.revision! });
  assert.equal(replaced.attr.size, 2n);
  await core.destroy();
});

test('quota publication can consume and close a source from its own filesystem', async () => {
  const { core } = fixture(8);
  await writeFuseFile(core, '/source', bytes('1234'));
  const entry = await core.publish!(core.root, bytes('copy'), readFuseFileStream(core, '/source'), { expected: null });
  assert.deepEqual(await readFuseFile(core, '/copy'), bytes('1234'));
  await assert.rejects(writeFuseFile(core, '/overflow', bytes('x')), { code: 'ENOSPC' });
  await core.forget(entry.ino, 1);
  await core.destroy();
}, 1000);

test('whole-file quota cleanup never removes a concurrent replacement', async () => {
  const raw = createMemoryFileSystem(), backing = raw.fuse!;
  backing.write = async () => {
    const entry = await backing.lookup(backing.root, bytes('file'));
    const replacement = await backing.publish!(backing.root, bytes('file'), toByteSource('other'), { expected: entry.attr.revision! });
    await backing.forget(entry.ino, 1); await backing.forget(replacement.ino, 1);
    throw Object.assign(new Error('quota exceeded'), { code: 'ENOSPC' });
  };
  const core = withFileSystemQuota(raw, { maxBytes: 10 }).fuse!;
  await assert.rejects(writeFuseFile(core, '/file', bytes('x')), { code: 'ENOSPC' });
  assert.deepEqual(await readFuseFile(core, '/file'), bytes('other'));
  await core.destroy();
});

test('quota creation preserves expected revisions and owned cleanup authority', async () => {
  const { raw, core } = fixture(4);
  const owned = await core.create!(core.root, bytes('owned'), { flag: 'wx', expected: null, ownCleanup: true });
  assert.ok(owned.cleanup);
  await core.write!(owned.ino, owned.fh, 0n, bytes('1234'));
  await assert.rejects(core.create!(core.root, bytes('owned'), { flag: 'w', expected: null, ownCleanup: true }), { code: 'EEXIST' });
  assert.deepEqual(await readFuseFile(core, '/owned'), bytes('1234'));
  await assert.rejects(writeFuseFile(core, '/other', bytes('x')), { code: 'ENOSPC' });
  await core.destroy();
  await owned.cleanup.remove();
  await owned.cleanup.close();
  await assert.rejects(raw.stat('/owned'), { code: 'ENOENT' });
});

for (const anonymous of [false, true]) test(`quota mutation drains a closing ${anonymous ? 'anonymous' : 'linked'} handle before accounting`, async () => {
  const { raw, core } = fixture(4);
  const file = anonymous ? await core.createAnonymous!(core.root, 0o600)
    : await core.create!(core.root, bytes('source'), { flag: 'wx' });
  await core.write!(file.ino, file.fh, 0n, bytes('1234'));
  await core.forget(file.ino, 1);
  let enter!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const release = raw.fuse!.release;
  raw.fuse!.release = async (ino, fh) => {
    if (fh === file.fh) { enter(); await gate; }
    await release(ino, fh);
  };
  const closing = core.release(file.ino, file.fh);
  await entered;
  let settled = false;
  const writing = writeFuseFile(core, '/new', bytes('x'));
  const outcome = writing.then(() => ({ ok: true }), error => ({ error }));
  void outcome.then(() => { settled = true; });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'closing storage must remain charged until backing release finishes');
    resume();
    await closing;
    const result = await outcome;
    if (anonymous) assert.deepEqual(result, { ok: true });
    else { assert.ok('error' in result); assert.equal((result.error as {code?: string}).code, 'ENOSPC'); }
  } finally { resume(); await closing; await outcome; await core.destroy(); }
});

test('quota release preserves a falsey close failure and retires its accounting', async () => {
  const { raw, core } = fixture(4);
  const file = await core.createAnonymous!(core.root, 0o600);
  await core.write!(file.ino, file.fh, 0n, bytes('1234'));
  await core.forget(file.ino, 1);
  const release = raw.fuse!.release;
  raw.fuse!.release = async (ino, fh) => { await release(ino, fh); if (fh === file.fh) throw false; };
  await assert.rejects(core.release(file.ino, file.fh), error => error === false);
  await writeFuseFile(core, '/new', bytes('1234'));
  await core.destroy();
});
