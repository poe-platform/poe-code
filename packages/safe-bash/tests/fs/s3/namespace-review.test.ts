import { mkdirFusePath, renameFusePath, removeFusePath, rmdirFusePath } from '../../../../safe-fs/src/fs/fuse-path-mutations.js';
import { readFuseFile, writeFuseFile, statFusePath, openFuseFile, readFuseDirectory, readFuseFileStream, resolveFusePath } from '../../../../safe-fs/src/fs/fuse-runtime.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMountFuseFileSystem } from '../../../../safe-fs/src/fs/mount/fuse.js';
import { compareFuseInodes } from '../../../../safe-fs/src/fs/fuse-identity.js';
import { createNodeFsBridge } from '../../../../safe-fs/src/node/filesystem.js';
import { toByteSource } from '../../../../safe-fs/src/contracts/io.js';
import type { FuseRevision } from '../../../../safe-fs/src/contracts/fuse.js';
import {
  createS3NamespaceFileSystem, MockS3Client, S3ServiceError,
  type S3NamespaceOptions, type S3ObjectInput, type S3PutInput, type S3RequestOptions,
} from '../../../../safe-fs/src/fs/s3/index.js';

const location = { Bucket: 'review', Key: 'namespace.json' };
const bytes = (text: string) => new TextEncoder().encode(text);

async function fixture(limits: Partial<Pick<S3NamespaceOptions, 'maxBytes' | 'maxEntries' | 'maxManifestBytes' | 'maxAttempts'>> = {}) {
  const gate: { beforePut?: (input: S3PutInput) => void | Promise<void> } = {};
  const client = new MockS3Client({
    buckets: [location.Bucket],
    async authorize(request) {
      if (request.operation !== 'putObject' || !('Body' in request.input)) return;
      const action = gate.beforePut;
      delete gate.beforePut;
      await action?.(request.input);
    },
  });
  const options = { client, bucket: location.Bucket, key: location.Key, ...limits };
  const fs = await createS3NamespaceFileSystem(options);
  return { client, fs, gate, options };
}

test('namespace review: streaming capability and method are both required before transport work', async context => {
  for (const missing of ['capability', 'method']) {
    await context.test(missing, async () => {
      const client = new MockS3Client({ buckets: [location.Bucket] });
      if (missing === 'capability') Object.defineProperty(client, 'capabilities', { value: { conditionalPut: true } });
      else Object.defineProperty(client, 'getObjectStream', { value: undefined });
      await assert.rejects(createS3NamespaceFileSystem({ client, bucket: location.Bucket, key: location.Key }), { code: 'ENOTSUP' });
      assert.equal(client.requests.length, 0);
    });
  }
});

test('namespace review: initialization losing IfNoneMatch adopts the winning namespace', async () => {
  let race = true;
  const client = new MockS3Client({
    buckets: [location.Bucket],
    async authorize(request) {
      if (!race || request.operation !== 'putObject') return;
      race = false;
      assert.ok('IfNoneMatch' in request.input && request.input.IfNoneMatch === '*');
      const winner = await createS3NamespaceFileSystem({ client, bucket: location.Bucket, key: location.Key });
      await writeFuseFile(winner, '/winner', bytes('retained'));
    },
  });
  const fs = await createS3NamespaceFileSystem({ client, bucket: location.Bucket, key: location.Key });
  assert.equal(race, false);
  assert.deepEqual(await readFuseFile(fs, '/winner'), bytes('retained'));
  await writeFuseFile(fs, '/loser', bytes('adopted'));
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['loser', 'winner']);
});

test('namespace review: rmdir rechecks emptiness after a conditional PUT loses to child creation', async () => {
  const { fs, client, gate, options } = await fixture();
  const peer = await createS3NamespaceFileSystem(options);
  await mkdirFusePath(fs, '/temporary');
  const start = client.requests.length;
  gate.beforePut = async input => {
    assert.ok(input.IfMatch);
    const directory = await resolveFusePath(peer, '/temporary');
    try { await peer.publish!(directory.ino, bytes('new'), toByteSource('keep'), { expected: null }); }
    finally { await directory.forget(); }
  };
  await assert.rejects(rmdirFusePath(fs, '/temporary'), { code: 'ENOTEMPTY' });
  assert.equal(client.requests.slice(start).filter(request => request.operation === 'putObject').length, 2);
  assert.deepEqual(await readFuseFile(fs, '/temporary/new'), bytes('keep'));
});

test('namespace review: conditional tree removal rechecks target identity after a lost PUT', async () => {
  const { fs, gate, options } = await fixture();
  const peer = await createS3NamespaceFileSystem(options);
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/old', bytes('old'));
  const expected = await statFusePath(fs, '/temporary');
    gate.beforePut = async () => {
    await renameFusePath(peer, '/temporary', '/moved');
    await mkdirFusePath(peer, '/temporary');
    const directory = await resolveFusePath(peer, '/temporary');
    try { await peer.publish!(directory.ino, bytes('new'), toByteSource('keep'), { expected: null }); }
    finally { await directory.forget(); }
  };
  await assert.rejects(fs.removeTree!(fs.root, bytes('temporary'), { expected: expected.revision! }), { code: 'EAGAIN' });
  assert.deepEqual(await readFuseFile(fs, '/temporary/new'), bytes('keep'));
  assert.deepEqual(await readFuseFile(fs, '/moved/old'), bytes('old'));
});

test('namespace review: cleanup rejects a replaced parent even when the target inode survives', async () => {
  const { fs, gate, options } = await fixture();
  const peer = await createS3NamespaceFileSystem(options);
  await mkdirFusePath(fs, '/parent/temporary', { recursive: true });
  await writeFuseFile(fs, '/parent/temporary/keep', bytes('keep'));
  const parent = await resolveFusePath(fs, '/parent');
  const target = await resolveFusePath(fs, '/parent/temporary');
  const cleanup = await fs.prepareTreeCleanup!(parent.ino, bytes('temporary'), target.ino);
  gate.beforePut = async () => {
    await renameFusePath(peer, '/parent', '/old-parent');
    await mkdirFusePath(peer, '/parent');
    await renameFusePath(peer, '/old-parent/temporary', '/parent/temporary');
  };
  await assert.rejects(cleanup.remove(), { code: 'EAGAIN' });
  assert.equal((await statFusePath(fs, '/parent/temporary')).ino, target.attr.ino);
  assert.notEqual((await statFusePath(fs, '/parent')).ino, parent.attr.ino);
  assert.deepEqual(await readFuseFile(fs, '/parent/temporary/keep'), bytes('keep'));
  await parent.forget(); await target.forget();
});

test('namespace review: cleanup retries against current contents of the same directory', async () => {
  const { fs, gate, options } = await fixture();
  const peer = await createS3NamespaceFileSystem(options);
  await mkdirFusePath(fs, '/temporary');
  const expected = await statFusePath(fs, '/temporary');
    gate.beforePut = async () => {
    await writeFuseFile(peer, '/temporary/new', bytes('owned'));
    await writeFuseFile(peer, '/sibling', bytes('keep'));
  };
  await fs.removeTree!(fs.root, bytes('temporary'), { expected: expected.revision! });
  await assert.rejects(statFusePath(fs, '/temporary'), { code: 'ENOENT' });
  assert.deepEqual(await readFuseFile(fs, '/sibling'), bytes('keep'));
});

test('namespace review: conditional conflict retries are bounded for both conflict statuses', async context => {
  for (const status of [409, 412]) {
    await context.test(String(status), async () => {
      const { fs, client, gate } = await fixture({ maxAttempts: 3 });
      await writeFuseFile(fs, '/keep', bytes('keep'));
      let attempts = 0;
      const reject = (input: S3PutInput) => {
        assert.ok(input.IfMatch);
        attempts++;
        gate.beforePut = reject;
        throw new S3ServiceError('Conflict', status);
      };
      gate.beforePut = reject;
      await assert.rejects(removeFusePath(fs, '/keep'), { code: 'EAGAIN' });
      delete gate.beforePut;
      assert.equal(attempts, 3);
      assert.deepEqual(await readFuseFile(fs, '/keep'), bytes('keep'));
      assert.ok(client.requests.every(request => request.operation !== 'deleteObject'));
    });
  }
});

test('namespace review: conditional entry removal rejects a stale revision of the same inode', async () => {
  const { fs, client } = await fixture();
  await writeFuseFile(fs, '/file', bytes('old'));
  const expected = await statFusePath(fs, '/file');
    await writeFuseFile(fs, '/file', bytes('keep'));
  const current = await statFusePath(fs, '/file');
  assert.equal(current.ino, expected.ino);
  assert.notEqual(current.revision, expected.revision);
  const start = client.requests.length;
  const outcome = await fs.unlink!(fs.root, bytes('file'), { expected: expected.revision! }).then(() => 'fulfilled', error => error.code);
  const remaining = await readFuseFile(fs, '/file').then(data => Array.from(data), error => error.code);
  assert.deepEqual({
    outcome, remaining, puts: client.requests.slice(start).filter(request => request.operation === 'putObject').length,
  }, { outcome: 'EAGAIN', remaining: Array.from(bytes('keep')), puts: 0 });
});

test('namespace review: tree removal refuses terminal dot without deleting the resolved directory', async () => {
  const { fs, client } = await fixture();
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/keep', bytes('keep'));
  const expected = await statFusePath(fs, '/temporary');
    const start = client.requests.length;
  const outcome = await removeFusePath(fs, '/temporary/.', { recursive: true, expected: expected.revision! }).then(() => 'fulfilled', () => 'rejected');
  const remaining = await readFuseFile(fs, '/temporary/keep').then(data => Array.from(data), error => error.code);
  assert.deepEqual({
    outcome, remaining, puts: client.requests.slice(start).filter(request => request.operation === 'putObject').length,
  }, { outcome: 'rejected', remaining: Array.from(bytes('keep')), puts: 0 });
});

test('namespace review: forged revision cannot authorize removal', async () => {
  const { fs } = await fixture();
  await mkdirFusePath(fs, '/temporary');
  await assert.rejects(fs.removeTree!(fs.root, bytes('temporary'), { expected: {} as FuseRevision }), { code: 'EAGAIN' });
  assert.equal((await statFusePath(fs, '/temporary')).type, 'directory');
});

test('namespace review: root cleanup is refused even with matching observations', async () => {
  const { fs, client } = await fixture();
  await writeFuseFile(fs, '/keep', bytes('keep'));
  const expected = await statFusePath(fs, '/');
  const start = client.requests.length;
  await assert.rejects(removeFusePath(fs, '/', { recursive: true, expected: expected.revision! }), { code: 'EBUSY' });
  assert.equal(client.requests.slice(start).filter(request => request.operation === 'putObject').length, 0);
  assert.deepEqual(await readFuseFile(fs, '/keep'), bytes('keep'));
});

test('namespace review: atomic publication retains old readers and rejects competing revisions', async () => {
  const { fs } = await fixture();
  await writeFuseFile(fs, '/file', bytes('old'));
  const old = await openFuseFile(fs, '/file', { flag: 'r' });
  const expected = old.attr.revision!;
  const published = await fs.publish!(fs.root, bytes('file'), toByteSource('new'), { expected });
  assert.deepEqual(await fs.read(old.ino, old.fh, 0n, 3), bytes('old'));
  assert.equal((await fs.getattr(old.ino, old.fh)).ino, old.attr.ino);
  await assert.rejects(fs.publish!(fs.root, bytes('file'), toByteSource('bad'), { expected }), { code: 'EAGAIN' });
  await old.release(); await fs.forget(published.ino, 1);
  assert.deepEqual(await readFuseFile(fs, '/file'), bytes('new'));
});

test('namespace review: an open inode survives tree cleanup without following a replacement path', async () => {
  const { fs } = await fixture();
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/file', bytes('old'));
  const file = await openFuseFile(fs, '/temporary/file', { flag: 'r' });
  await fs.removeTree!(fs.root, bytes('temporary'), { expected: (await statFusePath(fs, '/temporary')).revision! });
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/file', bytes('new'));
  assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 3), bytes('old'));
  assert.equal((await fs.getattr(file.ino, file.fh)).ino, file.attr.ino);
  assert.notEqual((await statFusePath(fs, '/temporary/file')).ino, file.attr.ino);
  await file.release();
});

test('namespace review: publication rechecks its revision after a conditional race', async () => {
  const { fs, gate, options } = await fixture();
  const peer = await createS3NamespaceFileSystem(options);
  await writeFuseFile(fs, '/file', bytes('old'));
  const expected = (await statFusePath(fs, '/file')).revision!;
  gate.beforePut = () => writeFuseFile(peer, '/file', bytes('keep'));
  await assert.rejects(fs.publish!(fs.root, bytes('file'), toByteSource('bad'), { expected }), { code: 'EAGAIN' });
  assert.deepEqual(await readFuseFile(fs, '/file'), bytes('keep'));
});

test('namespace review: precommit abort preserves errno-shaped reason and never retries removal', async () => {
  const { fs, client, gate } = await fixture();
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/keep', bytes('keep'));
  const expected = await statFusePath(fs, '/temporary');
    const controller = new AbortController();
  const reason = { code: 'ENOENT', $metadata: { httpStatusCode: 412 } };
  const start = client.requests.length;
  gate.beforePut = () => controller.abort(reason);
  await assert.rejects(fs.removeTree!(fs.root, bytes('temporary'), { expected: expected.revision!, signal: controller.signal }), error => error === reason);
  assert.equal(client.requests.slice(start).filter(request => request.operation === 'putObject').length, 1);
  assert.deepEqual(await readFuseFile(fs, '/temporary/keep'), bytes('keep'));
});

test('namespace review: cancellation during manifest streaming closes the producer and preserves a falsey reason', async context => {
  const { fs, client } = await fixture();
  const response = await client.getObjectStream(location);
  const original = (await client.getObject(location)).Body;
  assert.ok(original instanceof Uint8Array);
  const controller = new AbortController();
  let closed = false;
  context.mock.method(client, 'getObjectStream', async (_input: S3ObjectInput, forwarded?: S3RequestOptions) => {
    assert.equal(forwarded?.abortSignal, controller.signal);
    return { ...response, Body: (async function* () {
      try {
        yield original.slice(0, 8);
        controller.abort(false);
        yield original.slice(8);
      } finally { closed = true; }
    })() };
  });
  const start = client.requests.length;
  await assert.rejects(mkdirFusePath(fs, '/cancelled', { signal: controller.signal }), error => error === false);
  assert.equal(closed, true);
  assert.equal(client.requests.length, start);
});

test('namespace review: publication and append account for the whole namespace without partial commits', async () => {
  const { fs } = await fixture({ maxBytes: 5 });
  await writeFuseFile(fs, '/first', bytes('abcd'));
  await writeFuseFile(fs, '/second', bytes('e'));
  await writeFuseFile(fs, '/first', bytes('a'));
  await writeFuseFile(fs, '/second', bytes('bcd'), { flag: 'a' });
  await assert.rejects(fs.publish!(fs.root, bytes('copy'), readFuseFileStream(fs, '/second'), { expected: null }), { code: 'ENOSPC' });
  await assert.rejects(writeFuseFile(fs, '/first', bytes('xy'), { flag: 'a' }), { code: 'ENOSPC' });
  assert.deepEqual(await readFuseFile(fs, '/first'), bytes('a'));
  assert.deepEqual(await readFuseFile(fs, '/second'), bytes('ebcd'));
  await assert.rejects(statFusePath(fs, '/copy'), { code: 'ENOENT' });
  await removeFusePath(fs, '/second');
  await fs.publish!(fs.root, bytes('copy'), readFuseFileStream(fs, '/first'), { expected: null });
  assert.deepEqual(await readFuseFile(fs, '/copy'), bytes('a'));
});

test('namespace review: mkdir exceeding the entry budget cannot modify its parent', async () => {
  const { fs, client } = await fixture({ maxEntries: 2 });
  const parent = await fs.mkdir!(fs.root, bytes('keep'), 0o755);
  const start = client.requests.length;
  await assert.rejects(fs.mkdir!(parent.ino, bytes('child'), 0o755), { code: 'ENOSPC' });
  assert.equal(client.requests.slice(start).filter(request => request.operation === 'putObject').length, 0);
  await assert.rejects(statFusePath(fs, '/keep/child'), { code: 'ENOENT' });
  assert.equal((await fs.getattr(parent.ino)).revision, parent.attr.revision);
  await fs.forget(parent.ino, 1);
});

test('namespace review: malformed and over-budget persisted schemas fail before mutation', async context => {
  const root = { ino: 1, revision: 1, type: 'directory', mode: 0o755, time: 1, bytes: [] };
  const file = { ino: 2, revision: 1, type: 'file', mode: 0o644, time: 1, bytes: [1] };
  const valid = { version: 1, identity: 'schema-review', nextInode: 3, nodes: { '/': root, '/file': file } };
  const cases = [
    { name: 'duplicate inode', nodes: { '/': root, '/file': { ...file, ino: 1 } }, code: 'EIO' },
    { name: 'missing parent', nodes: { '/': root, '/absent/file': file }, code: 'EIO' },
    { name: 'directory payload', nodes: { '/': { ...root, bytes: [0] } }, code: 'EIO' },
    { name: 'noncanonical path', nodes: { '/': root, '/a/../file': file }, code: 'EIO' },
    { name: 'fractional byte', nodes: { '/': root, '/file': { ...file, bytes: [0.5] } }, code: 'EIO' },
    { name: 'out-of-range byte', nodes: { '/': root, '/file': { ...file, bytes: [256] } }, code: 'EIO' },
    { name: 'invalid revision', nodes: { '/': root, '/file': { ...file, revision: 0 } }, code: 'EIO' },
    { name: 'unallocated inode', nodes: { '/': root, '/file': { ...file, ino: 3 } }, code: 'EIO' },
    { name: 'total byte limit', nodes: { '/': root, '/file': { ...file, bytes: [0, 1, 2] } }, code: 'ENOSPC' },
    { name: 'entry limit', nodes: valid.nodes, code: 'ENOSPC', maxEntries: 1 },
  ];
  for (const entry of cases) {
    await context.test(entry.name, async () => {
      const client = new MockS3Client({ buckets: [location.Bucket] });
      const body = bytes(JSON.stringify({ ...valid, nodes: entry.nodes }));
      await client.putObject({ ...location, Body: body });
      const start = client.requests.length;
      await assert.rejects(createS3NamespaceFileSystem({ client, bucket: location.Bucket, key: location.Key, maxBytes: 2, maxEntries: entry.maxEntries ?? 3 }), { code: entry.code });
      assert.equal(client.requests.slice(start).filter(request => request.operation === 'putObject').length, 0);
      assert.deepEqual((await client.getObject(location)).Body, body);
    });
  }
});

test('namespace review: oversized manifest streams stop before parsing or pulling further chunks', async context => {
  const { fs, client } = await fixture({ maxManifestBytes: 2048 });
  const response = await client.getObjectStream(location);
  let pulls = 0;
  let closed = false;
  context.mock.method(client, 'getObjectStream', async () => ({ ...response, ContentLength: 1, Body: (async function* () {
    try {
      pulls++;
      yield new Uint8Array(2049);
      pulls++;
      yield bytes('must not be read');
    } finally { closed = true; }
  })() }));
  const parse = context.mock.method(JSON, 'parse');
  await assert.rejects(statFusePath(fs, '/'), { code: 'EFBIG' });
  assert.equal(pulls, 1);
  assert.equal(closed, true);
  assert.equal(parse.mock.callCount(), 0);
});

test('namespace review: a missing manifest is not silently reinitialized by an existing handle', async () => {
  const { fs, client } = await fixture();
  await mkdirFusePath(fs, '/temporary');
  const expected = await statFusePath(fs, '/temporary');
    await client.deleteObject(location);
  const start = client.requests.length;
  await assert.rejects(fs.removeTree!(fs.root, bytes('temporary'), { expected: expected.revision! }), { code: 'EIO' });
  await assert.rejects(mkdirFusePath(fs, '/resurrected'), { code: 'EIO' });
  assert.ok(client.requests.slice(start).every(request => request.operation === 'getObject'));
});

test('namespace review: replaced manifest identity after a lost commit invalidates stale root observations', async () => {
  const { fs, client, gate, options } = await fixture();
  await mkdirFusePath(fs, '/temporary');
  await writeFuseFile(fs, '/temporary/keep', bytes('keep'));
  const expected = await statFusePath(fs, '/temporary');
    const saved = (await client.getObject(location)).Body;
  assert.ok(saved instanceof Uint8Array);
  const replacement = bytes(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(saved)), identity: 'replacement-review' }));
  gate.beforePut = async () => { await client.putObject({ ...location, Body: replacement }); };
  await assert.rejects(fs.removeTree!(fs.root, bytes('temporary'), { expected: expected.revision! }), { code: 'EIO' });
  assert.deepEqual((await client.getObject(location)).Body, replacement);
  await assert.rejects(statFusePath(fs, '/'), { code: 'EIO' });
  const fresh = await createS3NamespaceFileSystem(options);
  assert.deepEqual(await readFuseFile(fresh, '/temporary/keep'), bytes('keep'));
});

for (const operation of ['stat', 'readFile', 'open'] as const) {
  test(`namespace review: ${operation} requires a directory for a trailing slash`, async () => {
    const { fs, client } = await fixture();
    await writeFuseFile(fs, '/file', bytes('keep'));
    const start = client.requests.length;
    const outcome = await (operation === 'open'
      ? openFuseFile(fs, '/file/', { flag: 'r' }).then(file => file.release())
      : operation === 'stat' ? statFusePath(fs, '/file/') : readFuseFile(fs, '/file/')).then(() => 'fulfilled', error => error.code);
    assert.deepEqual({
      outcome, puts: client.requests.slice(start).filter(request => request.operation === 'putObject').length,
    }, { outcome: 'ENOTDIR', puts: 0 });
    assert.deepEqual(await readFuseFile(fs, '/file'), bytes('keep'));
  });
}

for (const operation of ['writeFile', 'appendFile', 'unlink', 'rm', 'removeEntryConditional', 'rename-source', 'rename-destination', 'copy-source', 'copy-destination'] as const) {
  test(`namespace review: ${operation} cannot mutate a regular file through a trailing slash`, async () => {
    const { fs, client } = await fixture();
    await writeFuseFile(fs, '/file', bytes('keep'));
    await writeFuseFile(fs, '/other', bytes('source'));
    const expected = await statFusePath(fs, '/file');
        const saved = (await client.getObject(location)).Body;
    assert.ok(saved instanceof Uint8Array);
    const start = client.requests.length;
    const actions = {
      writeFile: () => writeFuseFile(fs, '/file/', bytes('bad')),
      appendFile: () => writeFuseFile(fs, '/file/', bytes('bad'), { flag: 'a' }),
      unlink: () => removeFusePath(fs, '/file/'),
      rm: () => removeFusePath(fs, '/file/', { recursive: true, force: true }),
      removeEntryConditional: () => removeFusePath(fs, '/file/', { expected: expected.revision! }),
      'rename-source': () => renameFusePath(fs, '/file/', '/other'),
      'rename-destination': () => renameFusePath(fs, '/other', '/file/'),
      'copy-source': () => createNodeFsBridge(fs).copyFile('/file/', '/other'),
      'copy-destination': () => createNodeFsBridge(fs).copyFile('/other', '/file/'),
    };
    const outcome = await actions[operation]().then(() => 'fulfilled', error => error.code);
    const current = (await client.getObject(location)).Body;
    assert.ok(current instanceof Uint8Array);
    assert.deepEqual({
      outcome, unchanged: Buffer.from(current).equals(saved),
      puts: client.requests.slice(start).filter(request => request.operation === 'putObject').length,
    }, { outcome: 'ENOTDIR', unchanged: true, puts: 0 });
  });
}

for (const operation of ['writeFile', 'appendFile', 'open', 'copyFile'] as const) {
  test(`namespace review: ${operation} cannot create a regular file at a missing trailing-slash path`, async () => {
    const { fs, client } = await fixture();
    await writeFuseFile(fs, '/source', bytes('keep'));
    const saved = (await client.getObject(location)).Body;
    assert.ok(saved instanceof Uint8Array);
    const start = client.requests.length;
    const actions = {
      writeFile: () => writeFuseFile(fs, '/missing/', bytes('bad')),
      appendFile: () => writeFuseFile(fs, '/missing/', bytes('bad'), { flag: 'a' }),
      open: async () => {
        const file = await openFuseFile(fs, '/missing/', { flag: 'wx' });
        await file.release();
      },
      copyFile: () => createNodeFsBridge(fs).copyFile('/source', '/missing/'),
    };
    const rejected = await actions[operation]().then(() => false, () => true);
    const current = (await client.getObject(location)).Body;
    assert.ok(current instanceof Uint8Array);
    assert.deepEqual({
      rejected, unchanged: Buffer.from(current).equals(saved),
      puts: client.requests.slice(start).filter(request => request.operation === 'putObject').length,
    }, { rejected: true, unchanged: true, puts: 0 });
  });
}

test('namespace review: directory trailing slashes remain valid for rename and conditional cleanup', async () => {
  const { fs } = await fixture();
  await mkdirFusePath(fs, '/temporary/');
  await writeFuseFile(fs, '/temporary/keep', bytes('owned'));
  const expected = await statFusePath(fs, '/temporary/');
  await renameFusePath(fs, '/temporary/', '/renamed/');
  assert.equal((await statFusePath(fs, '/renamed/')).ino, expected.ino);
  await removeFusePath(fs, '/renamed/', { recursive: true, expected: expected.revision! });
  await assert.rejects(statFusePath(fs, '/renamed'), { code: 'ENOENT' });
});

for (const prefix of ['file', 'missing'] as const) {
  test(`namespace review: ${prefix} prefix must be traversable before dot-dot reduction`, async () => {
    const { fs, client } = await fixture();
    await writeFuseFile(fs, '/file', bytes('not a directory'));
    await writeFuseFile(fs, '/victim', bytes('keep'));
    const saved = (await client.getObject(location)).Body;
    assert.ok(saved instanceof Uint8Array);
    const start = client.requests.length;
    const outcome = await removeFusePath(fs, `/${prefix}/../victim`).then(() => 'fulfilled', error => error.code);
    const current = (await client.getObject(location)).Body;
    assert.ok(current instanceof Uint8Array);
    assert.deepEqual({
      outcome, unchanged: Buffer.from(current).equals(saved),
      puts: client.requests.slice(start).filter(request => request.operation === 'putObject').length,
    }, { outcome: prefix === 'file' ? 'ENOTDIR' : 'ENOENT', unchanged: true, puts: 0 });
  });
}

test('namespace review: complete identities must not classify two views of the same manifest entry as distinct', async () => {
  const { fs, options } = await fixture();
  await writeFuseFile(fs, '/file', bytes('shared'));
  const peer = await createS3NamespaceFileSystem(options);
  const view = createMountFuseFileSystem([{ path: '/', core: fs, readOnly: false }]);
  const left = await resolveFusePath(view, '/file'), right = await resolveFusePath(peer, '/file');
  assert.deepEqual(await readFuseFile(peer, '/file'), bytes('shared'));
  assert.notEqual(await compareFuseInodes(view, left.ino, peer, right.ino, {}), false);
  await left.forget(); await right.forget(); await view.destroy(); await peer.destroy();
});
