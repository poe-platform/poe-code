import {expect, test} from 'vitest';
import {createS3FuseFileSystem} from '../src/fs/s3/fuse.js';
import {createS3NamespaceFileSystem} from '../src/fs/s3/namespace.js';
import {MockS3Client} from '../src/fs/s3/mock.js';
import {readFuseFile, resolveFusePath, writeFuseFile} from '../src/fs/fuse-runtime.js';

test.each(['maxReadBytes', 'maxStreamBytes'] as const)('flat S3 admits known append growth against %s without effects', async limit => {
  const transport = new MockS3Client({buckets: ['bucket']});
  const fs = createS3FuseFileSystem({transport, bucket: 'bucket', [limit]: 4});
  await writeFuseFile(fs, '/file', Uint8Array.of(1, 2, 3));
  const file = await resolveFusePath(fs, '/file');
  try {
    const before = transport.requests.length;
    await expect(fs.access(file.ino, 2, {appendBytes: 2n})).rejects.toMatchObject({code: 'EFBIG'});
    await expect(fs.access(fs.root, 2, {appendBytes: 5n})).rejects.toMatchObject({code: 'EFBIG'});
    await fs.access(file.ino, 2, {appendBytes: 1n});
    await fs.access(file.ino, 2, {appendBytes: 0n});
    await fs.access(fs.root, 2, {appendBytes: 4n});
    expect(transport.requests).toHaveLength(before);
    expect(await readFuseFile(fs, '/file')).toEqual(Uint8Array.of(1, 2, 3));
  } finally { await file.forget(); await fs.destroy(); }
});

test.each([
  [{maxFileBytes: 4}, 'EFBIG'],
  [{maxBytes: 5}, 'ENOSPC'],
] as const)('S3 namespace admits live file and aggregate append capacity: %j', async (limits, code) => {
  const client = new MockS3Client({buckets: ['bucket']});
  const fs = await createS3NamespaceFileSystem({client, bucket: 'bucket', key: 'manifest', ...limits});
  await writeFuseFile(fs, '/file', Uint8Array.of(1, 2, 3));
  await writeFuseFile(fs, '/other', Uint8Array.of(4));
  const file = await resolveFusePath(fs, '/file');
  try {
    const before = client.requests.length;
    await expect(fs.access(file.ino, 2, {appendBytes: 2n})).rejects.toMatchObject({code});
    await expect(fs.access(fs.root, 2, {appendBytes: 5n})).rejects.toMatchObject({code});
    await fs.access(file.ino, 2, {appendBytes: 1n});
    await fs.access(file.ino, 2, {appendBytes: 0n});
    expect(client.requests.slice(before).every(request => request.operation === 'getObject')).toBe(true);
    expect(await readFuseFile(fs, '/file')).toEqual(Uint8Array.of(1, 2, 3));
  } finally { await file.forget(); await fs.destroy(); }
});

test.each([{maxStagedBytes: 4}, {maxStagedPages: 1}])('S3 namespace admits prospective child staging before publication: %j', async limits => {
  const client = new MockS3Client({buckets: ['bucket']});
  const fs = await createS3NamespaceFileSystem({client, bucket: 'bucket', key: 'manifest', chunkBytes: 4, ...limits});
  try {
    const before = client.requests.length;
    await expect(fs.access(fs.root, 2, {appendBytes: 5n})).rejects.toMatchObject({code: 'ENOSPC'});
    await fs.access(fs.root, 2, {appendBytes: 4n});
    await fs.access(fs.root, 2, {appendBytes: 0n});
    expect(client.requests.slice(before).every(request => request.operation === 'getObject')).toBe(true);
  } finally { await fs.destroy(); }
});

test.each(['flat', 'namespace'])('S3 %s rejects malformed append lengths before transport', async kind => {
  const client = new MockS3Client({buckets: ['bucket']});
  const fs = kind === 'flat' ? createS3FuseFileSystem({transport: client, bucket: 'bucket'})
    : await createS3NamespaceFileSystem({client, bucket: 'bucket', key: 'manifest'});
  try {
    const before = client.requests.length;
    for (const appendBytes of [-1n, 1n << 64n, 1, null]) {
      await expect(fs.access(fs.root, 2, {appendBytes} as never)).rejects.toMatchObject({code: 'EINVAL'});
    }
    expect(client.requests).toHaveLength(before);
  } finally { await fs.destroy(); }
});

test('namespace append admission counts retained unlinked storage until its final reference is released', async () => {
  const client = new MockS3Client({buckets: ['bucket']});
  const fs = await createS3NamespaceFileSystem({client, bucket: 'bucket', key: 'manifest', maxBytes: 6});
  await writeFuseFile(fs, '/file', Uint8Array.of(1, 2));
  await writeFuseFile(fs, '/other', Uint8Array.of(3, 4, 5));
  const file = await resolveFusePath(fs, '/file'), other = await resolveFusePath(fs, '/other');
  try {
    await fs.unlink!(fs.root, new TextEncoder().encode('other'));
    await fs.access(file.ino, 2, {appendBytes: 1n});
    await expect(fs.access(file.ino, 2, {appendBytes: 2n})).rejects.toMatchObject({code: 'ENOSPC'});
    await other.forget();
    await fs.access(file.ino, 2, {appendBytes: 2n});
  } finally { await file.forget(); await fs.destroy(); }
});

test('namespace append admission refreshes the live size after a peer extends the retained file', async () => {
  const client = new MockS3Client({buckets: ['bucket']});
  const options = {client, bucket: 'bucket', key: 'manifest', maxFileBytes: 4};
  const fs = await createS3NamespaceFileSystem(options), peer = await createS3NamespaceFileSystem(options);
  await writeFuseFile(fs, '/file', Uint8Array.of(1, 2));
  const file = await resolveFusePath(fs, '/file');
  try {
    await fs.access(file.ino, 2, {appendBytes: 2n});
    await writeFuseFile(peer, '/file', Uint8Array.of(3), {flag: 'a'});
    await expect(fs.access(file.ino, 2, {appendBytes: 2n})).rejects.toMatchObject({code: 'EFBIG'});
    await fs.access(file.ino, 2, {appendBytes: 1n});
  } finally { await file.forget(); await fs.destroy(); await peer.destroy(); }
});
