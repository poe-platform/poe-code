import { mkdirFusePath, renameFusePath, removeFusePath } from '../../../../safe-fs/src/fs/fuse-path-mutations.js';
import { readFuseFile, writeFuseFile, statFusePath, readFuseDirectory, openFuseFile } from '../../../../safe-fs/src/fs/fuse-runtime.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MockS3Client } from '../../../../safe-fs/src/fs/s3/mock.js';
import { createS3NamespaceFileSystem } from '../../../../safe-fs/src/fs/s3/namespace.js';

const options = { bucket: 'owned', key: 'namespace.json' };
const bytes = (value: string) => new TextEncoder().encode(value);

test('S3 namespace refuses a transport without verified conditional writes', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  Object.defineProperty(client, 'capabilities', { value: { streamingRead: true } });
  await assert.rejects(createS3NamespaceFileSystem({ ...options, client }), { code: 'ENOTSUP' });
  assert.equal(client.requests.length, 0);
});

test('S3 namespace persists explicit directories and binary files using only its manifest key', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const first = await createS3NamespaceFileSystem({ ...options, client });
  await mkdirFusePath(first, '/temporary');
  const file = await openFuseFile(first, '/temporary/file', { access: 'readwrite', flag: 'wx' });
  await first.write!(file.ino, file.fh, 0n, new Uint8Array([0, 255, 42]));
  await file.release();
  const second = await createS3NamespaceFileSystem({ ...options, client });
  assert.deepEqual(await readFuseFile(second, '/temporary/file'), new Uint8Array([0, 255, 42]));
  assert.deepEqual((await readFuseDirectory(second, '/temporary')).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: 'file', type: 'file' }]);
  assert.ok(client.requests.every(request => ['getObject', 'putObject'].includes(request.operation)));
  assert.ok(client.requests.every(request => 'Key' in request.input && request.input.Key === options.key));
});

test('S3 namespace cleanup refuses a replaced directory and preserves its new contents', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const first = await createS3NamespaceFileSystem({ ...options, client });
  const second = await createS3NamespaceFileSystem({ ...options, client });
  await mkdirFusePath(first, '/temporary');
  await writeFuseFile(first, '/temporary/owned', bytes('old'));
  const expected = await statFusePath(first, '/temporary');
  await renameFusePath(second, '/temporary', '/moved');
  await mkdirFusePath(second, '/temporary');
  await writeFuseFile(second, '/temporary/unrelated', bytes('keep'));
  await assert.rejects(first.removeTree!(first.root, bytes('temporary'), { expected: expected.revision! }), { code: 'EAGAIN' });
  assert.deepEqual(await readFuseFile(second, '/temporary/unrelated'), bytes('keep'));
  assert.deepEqual(await readFuseFile(second, '/moved/owned'), bytes('old'));
});

test('S3 namespace cleanup removes the owned subtree in one conditional mutation', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const fs = await createS3NamespaceFileSystem({ ...options, client });
  await mkdirFusePath(fs, '/temporary/child', { recursive: true });
  await writeFuseFile(fs, '/temporary/child/owned', bytes('owned'));
  await writeFuseFile(fs, '/sibling', bytes('keep'));
  const expected = await statFusePath(fs, '/temporary');
  const before = client.requests.filter(request => request.operation === 'putObject').length;
  await fs.removeTree!(fs.root, bytes('temporary'), { expected: expected.revision! });
  assert.equal(client.requests.filter(request => request.operation === 'putObject').length - before, 1);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: 'sibling', type: 'file' }]);
  assert.deepEqual(await readFuseFile(fs, '/sibling'), bytes('keep'));
});

test('independent S3 namespace clients preserve concurrent mutations', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const first = await createS3NamespaceFileSystem({ ...options, client });
  const second = await createS3NamespaceFileSystem({ ...options, client });
  await Promise.all([writeFuseFile(first, '/one', bytes('one')), writeFuseFile(second, '/two', bytes('two'))]);
  assert.deepEqual(await readFuseFile(first, '/one'), bytes('one'));
  assert.deepEqual(await readFuseFile(first, '/two'), bytes('two'));
});

test('S3 namespace limits and cancellation leave the committed tree unchanged', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const fs = await createS3NamespaceFileSystem({ ...options, client, maxBytes: 3 });
  await writeFuseFile(fs, '/keep', bytes('abc'));
  await assert.rejects(fs.publish!(fs.root, bytes('too-large'), (async function* () { yield bytes('x'); })(), { expected: null }), { code: 'ENOSPC' });
  const controller = new AbortController();
  controller.abort(new Error('cancel namespace mutation'));
  await assert.rejects(removeFusePath(fs, '/keep', { signal: controller.signal }), error => error === controller.signal.reason);
  assert.deepEqual(await readFuseFile(fs, '/keep'), bytes('abc'));
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: 'keep', type: 'file' }]);
});

test('S3 namespace conditional publication cannot overwrite a replacement', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const fs = await createS3NamespaceFileSystem({ ...options, client });
  await writeFuseFile(fs, '/file', bytes('old'));
  const expected = (await statFusePath(fs, '/file')).revision!;
  await removeFusePath(fs, '/file');
  await writeFuseFile(fs, '/file', bytes('keep'));
  await assert.rejects(fs.publish!(fs.root, bytes('file'), (async function* () { yield bytes('new'); })(), { expected }), { code: 'EAGAIN' });
  assert.deepEqual(await readFuseFile(fs, '/file'), bytes('keep'));
});

test('S3 namespace admits the serialized manifest budget before allocating its JSON', async context => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const stringify = JSON.stringify;
  let serializations = 0;
  context.mock.method(JSON, 'stringify', ((value: any, ...args: any[]) => {
    if (value?.version === 1 && value.nodes) serializations++;
    return (stringify as (...args: any[]) => string)(value, ...args);
  }) as typeof JSON.stringify);
  await assert.rejects(createS3NamespaceFileSystem({ ...options, client, maxManifestBytes: 128 }), { code: 'EFBIG' });
  assert.equal(serializations, 0);
});

test('S3 namespace write flags retain exclusive-create and append semantics', async () => {
  const client = new MockS3Client({ buckets: ['owned'] });
  const fs = await createS3NamespaceFileSystem({ ...options, client });
  await writeFuseFile(fs, '/file', bytes('one'), { flag: 'wx' });
  await assert.rejects(writeFuseFile(fs, '/file', bytes('replace'), { flag: 'wx' }), { code: 'EEXIST' });
  await assert.rejects(writeFuseFile(fs, '/file', bytes('append'), { flag: 'ax' }), { code: 'EEXIST' });
  await writeFuseFile(fs, '/file', bytes('two'), { flag: 'a' });
  assert.deepEqual(await readFuseFile(fs, '/file'), bytes('onetwo'));
  await assert.rejects(writeFuseFile(fs, '/file', bytes('invalid'), { flag: 'invalid' as any }), { code: 'EINVAL' });
  await assert.rejects(writeFuseFile(fs, '/file', 'not bytes' as any), { code: 'EINVAL' });
});

test('S3 namespace refuses invalid descriptor configuration before initialization effects', async () => {
  for (const invalid of [{ maxOpenFiles: 0 }, { maxFileBytes: 0 }, { chunkBytes: Number.MAX_SAFE_INTEGER + 1 }, { maxStagedBytes: 0 }, { maxStagedPages: 0 }]) {
    const client = new MockS3Client({ buckets: ['owned'] });
    await assert.rejects(createS3NamespaceFileSystem({ ...options, client, ...invalid }));
    assert.equal(client.requests.length, 0);
  }
});

test('S3 namespace refuses unaccounted schema fields rather than serializing them on mutation', async () => {
  for (const extra of ['manifest', 'node']) {
    const client = new MockS3Client({ buckets: ['owned'] });
    await createS3NamespaceFileSystem({ ...options, client });
    const object = { Bucket: options.bucket, Key: options.key };
    const stored = await client.getObject(object);
    const value = JSON.parse(new TextDecoder().decode(stored.Body as Uint8Array));
    if (extra === 'manifest') value.unaccounted = 'not part of the encoding budget';
    else value.nodes['/'].unaccounted = 'not part of the encoding budget';
    await client.putObject({ ...object, Body: bytes(JSON.stringify(value)), IfMatch: stored.ETag! });
    await assert.rejects(createS3NamespaceFileSystem({ ...options, client }), { code: 'EIO' });
  }
});
