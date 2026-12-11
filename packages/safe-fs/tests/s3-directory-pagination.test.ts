import { expect, test, vi } from 'vitest';
import { iterateFuseDirectory, readFuseDirectory } from '../src/fs/fuse-runtime.js';
import { createS3FuseFileSystem, createS3Transport, MockS3Client } from '../src/fs/s3/index.js';

for (const ordered of [false, true]) {
  test.each([127, 128, 129, 512, 999, 1000, 1001, 2001])(
    `readFuseDirectory batches %i S3 files independently of consumer pages, ordered=${ordered}`,
    async count => {
      const client = new MockS3Client({ buckets: ['bucket'] });
      const names = Array.from({ length: count }, (_, index) => `file-${String(index).padStart(4, '0')}`);
      for (const Key of names) await client.putObject({ Bucket: 'bucket', Key, Body: new Uint8Array() });
      const transport = ordered ? client : createS3Transport(client);
      const fs = createS3FuseFileSystem({ transport, bucket: 'bucket' });
      const list = vi.spyOn(client, 'listObjectsV2');
      const head = vi.spyOn(client, 'headObject');
      try {
        const result = await readFuseDirectory(fs, '/');
        expect(result.map(entry => new TextDecoder().decode(entry.name))).toEqual(names);
        expect(result.every(entry => entry.type === 'file')).toBe(true);
        const pages = Math.ceil(count / 1000);
        expect(list.mock.calls.filter(([input]) => input.Prefix === '')).toHaveLength(pages);
        expect(list).toHaveBeenCalledTimes(ordered ? pages * 2 - 1 : pages + (pages > 1 ? count : 0));
        expect(head).not.toHaveBeenCalled();
      } finally { await fs.destroy(); }
    },
  );
}

test.each([false, true])('refuses a collision split across backend pages before yielding, ordered=%s', async ordered => {
  const client = new MockS3Client({ buckets: ['bucket'], pageSize: 2 });
  for (const Key of ['a', 'a-', 'a/child']) await client.putObject({ Bucket: 'bucket', Key, Body: new Uint8Array() });
  const transport = ordered ? client : createS3Transport(client);
  const fs = createS3FuseFileSystem({ transport, bucket: 'bucket' });
  try {
    await expect(iterateFuseDirectory(fs, '/').next()).rejects.toMatchObject({ code: 'ENOTSUP' });
  } finally { await fs.destroy(); }
});

test('an unordered transport must check a directory whose file is on a later page', async () => {
  const client = new MockS3Client({ buckets: ['bucket'] });
  await client.putObject({ Bucket: 'bucket', Key: 'a', Body: new Uint8Array() });
  vi.spyOn(client, 'listObjectsV2').mockResolvedValueOnce({
    CommonPrefixes: [{ Prefix: 'a/' }], IsTruncated: true, NextContinuationToken: 'later',
  });
  const fs = createS3FuseFileSystem({ transport: createS3Transport(client), bucket: 'bucket' });
  try {
    await expect(iterateFuseDirectory(fs, '/').next()).rejects.toMatchObject({ code: 'ENOTSUP' });
  } finally { await fs.destroy(); }
});

test('backend prefetch respects explicit listing and request budgets', async () => {
  const client = new MockS3Client({ buckets: ['bucket'] });
  for (const Key of ['a', 'b', 'c']) await client.putObject({ Bucket: 'bucket', Key, Body: new Uint8Array() });
  const list = vi.spyOn(client, 'listObjectsV2');
  const limited = createS3FuseFileSystem({ transport: client, bucket: 'bucket', maxListEntries: 1 });
  try {
    await expect(readFuseDirectory(limited, '/')).rejects.toMatchObject({ code: 'EFBIG' });
    expect(list.mock.calls.map(([input]) => input.MaxKeys)).toEqual([2]);
  } finally { await limited.destroy(); }
  list.mockClear();
  const exact = createS3FuseFileSystem({ transport: client, bucket: 'bucket', maxListEntries: 3, maxRequests: 1 });
  try {
    expect(await readFuseDirectory(exact, '/')).toHaveLength(3);
    expect(list).toHaveBeenCalledTimes(1);
  } finally { await exact.destroy(); }
});

test('cancelling a pending backend page prevents subsequent requests', async () => {
  const client = new MockS3Client({ buckets: ['bucket'] });
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const list = vi.spyOn(client, 'listObjectsV2').mockImplementation(async () => {
    started();
    return new Promise(() => {});
  });
  const controller = new AbortController();
  const fs = createS3FuseFileSystem({ transport: client, bucket: 'bucket' });
  try {
    const reading = readFuseDirectory(fs, '/', { signal: controller.signal });
    await ready;
    controller.abort(new Error('stop listing'));
    await expect(reading).rejects.toBe(controller.signal.reason);
    expect(list).toHaveBeenCalledTimes(1);
  } finally { await fs.destroy(); }
});

test('small reads reuse the backend page and old cookies replay evicted pages', async () => {
  const client = new MockS3Client({ buckets: ['bucket'] });
  for (const Key of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
    await client.putObject({ Bucket: 'bucket', Key, Body: new Uint8Array() });
  }
  const fs = createS3FuseFileSystem({ transport: client, bucket: 'bucket', pageSize: 3 });
  const list = vi.spyOn(client, 'listObjectsV2');
  const dh = await fs.opendir(fs.root);
  try {
    const first = await fs.readdir(fs.root, dh, 0n, 1);
    expect(first.entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(['a']);
    const calls = list.mock.calls.length;
    expect((await fs.readdir(fs.root, dh, 1n, 1)).entries[0]!.nextOffset).toBe(2n);
    expect((await fs.readdir(fs.root, dh, 2n, 1)).entries[0]!.nextOffset).toBe(3n);
    expect(list).toHaveBeenCalledTimes(calls);
    const next = await fs.readdir(fs.root, dh, 3n, 1);
    expect(new TextDecoder().decode(next.entries[0]!.name)).toBe('d');
    expect(list.mock.calls.filter(([input]) => input.Prefix === '')).toHaveLength(2);
    first.entries[0]!.name.fill(0);
    const rewound = await fs.readdir(fs.root, dh, 0n, 1);
    expect(new TextDecoder().decode(rewound.entries[0]!.name)).toBe('a');
    expect(list.mock.calls.filter(([input]) => input.Prefix === '')).toHaveLength(3);
    expect(await fs.readdir(fs.root, dh, 3n, 1)).toEqual(next);
    await expect(fs.readdir(fs.root, dh, 5n, 1)).rejects.toMatchObject({ code: 'EINVAL' });
  } finally { await fs.releasedir(fs.root, dh); await fs.destroy(); }
});

test('ordered mixed listings compare UTF-8 keys and prefixes together', async () => {
  const client = new MockS3Client({ buckets: ['bucket'] });
  const names = ['a', 'b', '\ue000', '\u{10000}'];
  for (const Key of ['a', 'b/child', '\ue000/child', '\u{10000}']) {
    await client.putObject({ Bucket: 'bucket', Key, Body: new Uint8Array() });
  }
  const fs = createS3FuseFileSystem({ transport: client, bucket: 'bucket', pageSize: 3 });
  const list = vi.spyOn(client, 'listObjectsV2');
  const head = vi.spyOn(client, 'headObject');
  try {
    const result = await readFuseDirectory(fs, '/');
    expect(result.map(entry => new TextDecoder().decode(entry.name))).toEqual(names);
    expect(result.map(entry => entry.type)).toEqual(['file', 'directory', 'directory', 'file']);
    expect(list).toHaveBeenCalledTimes(2);
    expect(head).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});
