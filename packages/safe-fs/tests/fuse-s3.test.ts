import { mkdirFusePath, rmdirFusePath, removeFusePath } from '../src/fs/fuse-path-mutations.js';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createS3FuseFileSystem } from '../src/fs/s3/fuse.js';
import { MockS3Client } from '../src/fs/s3/mock.js';
import { S3ServiceError } from '../src/fs/s3/transport.js';
import { readFuseFile, writeFuseFile, readFuseDirectory, openFuseFile, statFusePath } from '../src/fs/fuse-runtime.js';
import { toByteSource } from '../src/contracts/io.js';
const bytes = (value: string) => new TextEncoder().encode(value);
function fixture(options = {}) {
    const client = new MockS3Client({ buckets: ['bucket'] });
    const fs = createS3FuseFileSystem({ transport: client, bucket: 'bucket', ...options });
    return { client, fs, core: fs };
}
test('raw S3 FUSE reads configured remote objects without the legacy facade', async () => {
    const { fs, core } = fixture({ prefix: 'sandbox', maxReadBytes: 10 });
    await writeFuseFile(fs, '/file', bytes('remote'));
    assert.deepEqual(await readFuseFile(core, '/file', { maxBytes: 10 }), bytes('remote'));
    assert.equal((await readFuseDirectory(core, '/')).length, 1);
    await core.destroy();
});
test('S3 failed truncating acquisition discards its private image', async () => {
    const { fs } = fixture();
    await writeFuseFile(fs, '/file', bytes('original'));
    const controller = new AbortController(), reason = new Error('cancelled truncation');
    const aborting = { ...fs, async setattr(...args: Parameters<NonNullable<typeof fs.setattr>>) {
        const result = await fs.setattr!(...args); controller.abort(reason); return result;
    } };
    await assert.rejects(openFuseFile(aborting, '/file', { flag: 'w', signal: controller.signal }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, '/file'), bytes('original'));
    await fs.destroy();
});
test('S3 discard keeps an already acknowledged publication', async () => {
    const { fs } = fixture();
    await writeFuseFile(fs, '/file', bytes('original'));
    const entry = await fs.lookup(fs.root, bytes('file')), fh = await fs.open(entry.ino, { access: 'readwrite' });
    await fs.write!(entry.ino, fh, 0n, bytes('saved!!!')); await fs.flush!(entry.ino, fh);
    await fs.write!(entry.ino, fh, 0n, bytes('private!')); await fs.release(entry.ino, fh, { discard: true });
    await fs.forget(entry.ino, 1);
    assert.deepEqual(await readFuseFile(fs, '/file'), bytes('saved!!!'));
    await fs.destroy();
});
test('raw S3 FUSE owns streaming reads through unlink and namespace replacement', async () => {
    const { fs, core } = fixture();
    await writeFuseFile(fs, '/file', bytes('retained'));
    const file = await core.lookup(core.root, bytes('file'));
    const fh = await core.open(file.ino);
    await core.unlink!(core.root, bytes('file'));
    await writeFuseFile(fs, '/file', bytes('new'));
    assert.equal((await core.fileInfo!(file.ino, fh)).seekable, false);
    assert.deepEqual(await core.read(file.ino, fh, 0n, 3), bytes('ret'));
    assert.deepEqual(await core.read(file.ino, fh, 3n, 10), bytes('ained'));
    await assert.rejects(core.read(file.ino, fh, 0n, 1), { code: 'ESPIPE' });
    await core.release(file.ino, fh);
    await core.destroy();
});
test('raw S3 FUSE supports buffered writes and atomic conditional publication', async () => {
    const { fs, core } = fixture();
    await writeFuseFile(core, '/file', bytes('one'));
    assert.deepEqual(await readFuseFile(fs, '/file', { maxBytes: 100 }), bytes('one'));
    await writeFuseFile(core, '/file', bytes('replaced'));
    const resized = await core.lookup(core.root, bytes('file'));
    await core.setattr!(resized.ino, { size: 3n, atimeNs: 1500000n, mtimeNs: -500000n });
    assert.deepEqual(await readFuseFile(fs, '/file', { maxBytes: 100 }), bytes('rep'));
    assert.equal((await core.getattr(resized.ino)).atimeNs, 1500000n);
    assert.equal((await core.getattr(resized.ino)).mtimeNs, -500000n);
    const first = await core.lookup(core.root, bytes('file'));
    const published = await core.publish!(core.root, bytes('file'), toByteSource('two'), { expected: first.attr.revision! });
    assert.notEqual(first.ino, published.ino);
    await assert.rejects(core.publish!(core.root, bytes('file'), toByteSource('stale'), { expected: first.attr.revision! }), { code: 'EAGAIN' });
    assert.deepEqual(await readFuseFile(fs, '/file', { maxBytes: 100 }), bytes('two'));
    await core.destroy();
});
test('raw S3 exposes conditional publication so truncating open publishes before returning', async () => {
    const { fs } = fixture();
    await writeFuseFile(fs, '/file', bytes('old'));
    const writer = await openFuseFile(fs, '/file', { flag: 'w' });
    try {
        assert.equal((await fs.fileInfo!(writer.ino, writer.fh)).publication, 'conditional');
        assert.deepEqual(await readFuseFile(fs, '/file'), new Uint8Array());
        await fs.write!(writer.ino, writer.fh, 0n, bytes('new'));
        assert.deepEqual(await readFuseFile(fs, '/file'), new Uint8Array());
        await fs.flush!(writer.ino, writer.fh);
        assert.deepEqual(await readFuseFile(fs, '/file'), bytes('new'));
    } finally { await writer.release(); await fs.destroy(); }
});
test('raw S3 private changes do not claim the published revision or accept its guard', async () => {
    const { fs } = fixture();
    await writeFuseFile(fs, '/file', bytes('old'));
    const writer = await openFuseFile(fs, '/file', { flag: 'r', access: 'readwrite' });
    try {
        const published = await fs.getattr(writer.ino, writer.fh);
        await fs.write!(writer.ino, writer.fh, 0n, bytes('new'));
        assert.equal((await fs.getattr(writer.ino, writer.fh)).revision, undefined);
        await assert.rejects(fs.setattr!(writer.ino, { size: 1n }, writer.fh, { expected: published.revision! }), { code: 'EAGAIN' });
        assert.deepEqual(await fs.read(writer.ino, writer.fh, 0n, 3), bytes('new'));
        await fs.flush!(writer.ino, writer.fh);
        const current = await fs.getattr(writer.ino, writer.fh);
        assert.ok(current.revision);
        assert.notEqual(current.revision, published.revision);
    } finally { await writer.release(); await fs.destroy(); }
});
test('raw S3 rechecks a private resize guard after an earlier queued write', async () => {
    const { fs } = fixture();
    await writeFuseFile(fs, '/file', bytes('old'));
    const writer = await openFuseFile(fs, '/file', { flag: 'r', access: 'readwrite' });
    try {
        const expected = (await fs.getattr(writer.ino, writer.fh)).revision!;
        const write = fs.write!(writer.ino, writer.fh, 0n, bytes('new'));
        const resize = fs.setattr!(writer.ino, { size: 1n }, writer.fh, { expected });
        await assert.rejects(resize, { code: 'EAGAIN' });
        assert.equal(await write, 3);
        assert.deepEqual(await fs.read(writer.ino, writer.fh, 0n, 3), bytes('new'));
    } finally { await writer.release(); await fs.destroy(); }
});
test('raw S3 keeps revision receipts stable while old and current generations are retained', async () => {
    const { fs } = fixture();
    await writeFuseFile(fs, '/file', bytes('old'));
    const reader = await openFuseFile(fs, '/file', { flag: 'r' });
    const writer = await openFuseFile(fs, '/file', { flag: 'r', access: 'readwrite' });
    try {
        const original = (await fs.getattr(reader.ino, reader.fh)).revision;
        await fs.write!(writer.ino, writer.fh, 0n, bytes('new'));
        await fs.flush!(writer.ino, writer.fh);
        const current = (await fs.getattr(writer.ino, writer.fh)).revision;
        assert.notEqual(original, current);
        for (let index = 0; index < 2; index++) {
            assert.equal((await fs.getattr(reader.ino, reader.fh)).revision, original);
            assert.equal((await fs.getattr(writer.ino, writer.fh)).revision, current);
        }
    } finally { await reader.release(); await writer.release(); await fs.destroy(); }
});
test('raw S3 FUSE lists explicit and implicit directories and renames configured keys', async () => {
    const { fs, core } = fixture({ prefix: 'prefix', pageSize: 1 });
    await mkdirFusePath(fs, '/dir');
    await writeFuseFile(fs, '/dir/a', bytes('a'));
    await writeFuseFile(fs, '/dir/b', bytes('b'));
    const directory = await core.lookup(core.root, bytes('dir'));
    assert.deepEqual((await readFuseDirectory(core, '/dir')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['a', 'b']);
    await core.rename!(directory.ino, bytes('a'), directory.ino, bytes('renamed'));
    assert.deepEqual(await readFuseFile(fs, '/dir/renamed', { maxBytes: 100 }), bytes('a'));
    await assert.rejects(core.rmdir!(core.root, bytes('dir')), { code: 'ENOTEMPTY' });
    await core.destroy();
});
test('raw S3 FUSE preserves readonly and transport request limits', async () => {
    const { core } = fixture({ readOnly: true });
    await assert.rejects(core.create!(core.root, bytes('file'), { flag: 'w' }), { code: 'EROFS' });
    await core.destroy();
    const bounded = fixture({ maxRequests: 1 });
    await writeFuseFile(bounded.fs, '/file', bytes('x')).catch(() => { });
    await assert.rejects(bounded.core.lookup(bounded.core.root, bytes('file')), { code: 'EFBIG' });
    await bounded.core.destroy();
});
test('raw S3 FUSE rejects unsupported atomic contracts before acquiring producers or changing objects', async () => {
    const { fs, core, client } = fixture();
    await mkdirFusePath(fs, '/dir');
    const directory = await core.lookup(core.root, bytes('dir'));
    const guards = [{ parent: core.root, name: bytes('dir'), ino: directory.ino }];
    let started = false;
    const source = { async *[Symbol.asyncIterator]() { started = true; yield bytes('x'); } };
    const before = client.requests.length;
    await assert.rejects(core.create!(directory.ino, bytes('file'), { flag: 'w', ancestors: guards }), { code: 'ENOTSUP' });
    await assert.rejects(core.mkdir!(core.root, bytes('owned'), 0o700, { ownCleanup: true }), { code: 'ENOTSUP' });
    await assert.rejects(core.publish!(core.root, bytes('file'), source, { expected: null, preserveIdentity: true }), { code: 'ENOTSUP' });
    await assert.rejects(core.publish!(core.root, bytes('file'), source, { expected: null, backup: { parent: core.root, name: bytes('backup'), expected: null } }), { code: 'ENOTSUP' });
    assert.equal(started, false);
    assert.equal(client.requests.length, before);
    await assert.rejects(core.publish!(core.root, bytes('dir'), source, { expected: null }), { code: 'EISDIR' });
    assert.equal(started, false);
    await core.destroy();
});
test('raw S3 FUSE closes a read response acquired during cancellation and drains release', async () => {
    const { fs, core, client } = fixture();
    await writeFuseFile(fs, '/file', bytes('x'));
    const entry = await core.lookup(core.root, bytes('file'));
    const original = client.getObjectStream.bind(client);
    const controller = new AbortController();
    let closed = 0;
    client.getObjectStream = async (...args) => {
        const output = await original(...args);
        controller.abort(new Error('cancelled'));
        return { ...output, Body: { [Symbol.asyncIterator]() { return { async next() { return { value: bytes('x'), done: false }; }, async return() { closed++; return { value: undefined, done: true }; } }; } } };
    };
    await assert.rejects(core.open(entry.ino, { signal: controller.signal }), controller.signal.reason);
    assert.equal(closed, 1);
    await core.destroy();
});
test('raw S3 FUSE cancels a pending read before uncooperative next and return settle', async () => {
    const { fs, core, client } = fixture();
    await writeFuseFile(fs, '/file', bytes('x'));
    const entry = await core.lookup(core.root, bytes('file'));
    const original = client.getObjectStream.bind(client);
    let rejectNext!: (reason: unknown) => void;
    let rejectReturn!: (reason: unknown) => void;
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const next = new Promise<IteratorResult<Uint8Array>>((_, reject) => { rejectNext = reject; });
    const returned = new Promise<IteratorResult<Uint8Array>>((_, reject) => { rejectReturn = reject; });
    let closed = 0;
    client.getObjectStream = async (...args) => ({ ...await original(...args), Body: {
            [Symbol.asyncIterator]() {
                return {
                    next() { enter(); return next; },
                    return() { closed++; return returned; },
                };
            },
        } });
    const fh = await core.open(entry.ino);
    const controller = new AbortController();
    let result: {
        error: unknown;
    } | undefined;
    const reading = core.read(entry.ino, fh, 0n, 1, { signal: controller.signal }).catch(error => { result = { error }; });
    await entered;
    controller.abort(null);
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(result, { error: null });
        assert.equal(closed, 1);
        await assert.rejects(core.read(entry.ino, fh, 0n, 1), error => error === null);
        await core.release(entry.ino, fh);
        assert.equal(closed, 1);
        await core.destroy();
        rejectNext(new Error('late next failure'));
        rejectReturn(new Error('late return failure'));
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    finally {
        rejectNext(new Error('late next failure'));
        rejectReturn(new Error('late return failure'));
        // The producer's promises may settle after cancellation has completed.
        await Promise.allSettled([next, returned, reading]);
        await Promise.allSettled([core.destroy()]);
    }
});
test('raw S3 FUSE release drains an admitted read before returning its producer', async () => {
    const { fs, core, client } = fixture();
    await writeFuseFile(fs, '/file', bytes('x'));
    const entry = await core.lookup(core.root, bytes('file'));
    const original = client.getObjectStream.bind(client);
    let resolveNext!: (result: IteratorResult<Uint8Array>) => void;
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const next = new Promise<IteratorResult<Uint8Array>>(resolve => { resolveNext = resolve; });
    let closed = 0;
    client.getObjectStream = async (...args) => ({ ...await original(...args), Body: {
            [Symbol.asyncIterator]() {
                return {
                    next() { enter(); return next; },
                    async return() { closed++; return { done: true as const, value: undefined }; },
                };
            },
        } });
    const fh = await core.open(entry.ino);
    const reading = core.read(entry.ino, fh, 0n, 1);
    await entered;
    const releasing = core.release(entry.ino, fh);
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(closed, 0);
        resolveNext({ done: false, value: bytes('x') });
        assert.deepEqual(await reading, bytes('x'));
        await releasing;
        assert.equal(closed, 1);
    }
    finally {
        resolveNext({ done: true, value: undefined });
        await Promise.allSettled([reading, releasing]);
        await core.destroy();
    }
});
test('raw S3 FUSE preserves a producer TypeError when iterator cleanup also rejects', async () => {
    const { fs, core, client } = fixture();
    await writeFuseFile(fs, '/file', bytes('x'));
    const entry = await core.lookup(core.root, bytes('file'));
    const original = client.getObjectStream.bind(client);
    const failure = new TypeError('producer failed');
    let closed = 0;
    client.getObjectStream = async (...args) => ({ ...await original(...args), Body: {
            [Symbol.asyncIterator]() {
                return {
                    async next(): Promise<IteratorResult<Uint8Array>> { throw failure; },
                    async return(): Promise<IteratorResult<Uint8Array>> { closed++; throw null; },
                };
            },
        } });
    const fh = await core.open(entry.ino);
    await assert.rejects(core.read(entry.ino, fh, 0n, 1), error => error === failure);
    await core.release(entry.ino, fh);
    assert.equal(closed, 1);
    await core.destroy();
});
test('raw S3 publication streams bounded chunks directly into conditional transport', async () => {
    const { core, client } = fixture();
    const put = client.putObjectStream.bind(client), sizes: number[] = [];
    client.putObjectStream = async (input, options) => put({ ...input, Body: {
            async *[Symbol.asyncIterator]() { for await (const chunk of input.Body) {
                sizes.push(chunk.length);
                yield chunk;
            } },
        } }, options);
    const entry = await core.publish!(core.root, bytes('large'), toByteSource(new Uint8Array(150000)), { expected: null, maxBytes: 150000 });
    assert.equal(entry.attr.size, 150000n);
    assert.ok(sizes.length > 1);
    assert.ok(sizes.every(size => size <= 65536));
    await core.destroy();
});
test('raw S3 rename updates retained implicit directories and pending writable images', async () => {
    const { fs, core, client } = fixture();
    await client.putObject({ Bucket: 'bucket', Key: 'implicit/file', Body: bytes('old') });
    const directory = await core.lookup(core.root, bytes('implicit'));
    const entry = await core.lookup(directory.ino, bytes('file'));
    const fh = await core.open(entry.ino, { access: 'readwrite' });
    await core.write!(entry.ino, fh, 0n, bytes('new'));
    await core.rename!(core.root, bytes('implicit'), core.root, bytes('moved'));
    assert.equal(new TextDecoder().decode((await core.getpath!(directory.ino)).bytes()), '/moved');
    await core.flush!(entry.ino, fh);
    assert.deepEqual(await readFuseFile(fs, '/moved/file', { maxBytes: 100 }), bytes('new'));
    await core.destroy();
});
test('raw S3 guarded resize pins the exact root object and conditional flush rejects replacement', async () => {
    const { fs, core } = fixture();
    await writeFuseFile(fs, '/file', bytes('old'));
    const entry = await core.lookup(core.root, bytes('file'));
    const fh = await core.open(entry.ino, { access: 'write' });
    await core.setattr!(entry.ino, { size: 0n }, fh, { expected: entry.attr.revision!, ancestors: [{ parent: core.root, name: bytes('file'), ino: entry.ino }] });
    await writeFuseFile(fs, '/file', bytes('replacement'));
    await assert.rejects(core.flush!(entry.ino, fh), { code: 'EAGAIN' });
    await core.release(entry.ino, fh);
    assert.deepEqual(await readFuseFile(fs, '/file', { maxBytes: 100 }), bytes('replacement'));
    await core.destroy();
});

for (const [service, status, expected] of [
    ['SlowDown', 503, 'EAGAIN'], ['ServiceUnavailable', 503, 'EAGAIN'], ['Throttled', 429, 'EAGAIN'],
    ['RequestTimeout', 408, 'ETIMEDOUT'], ['TimeoutError', 0, 'ETIMEDOUT'],
    ['InvalidArgument', 400, 'EINVAL'], ['InvalidRequest', 0, 'EINVAL'], ['MetadataTooLarge', 400, 'EINVAL'],
    ['AbortError', 499, 'ECANCELED'], ['EntityTooLarge', 413, 'EFBIG'],
    ['InternalError', 500, 'EIO'],
] as const) test(`S3 maps ${service} to ${expected} and preserves its cause`, async () => {
    const failure = new S3ServiceError(service, status);
    const client = new MockS3Client({ buckets: ['bucket'], authorize() { throw failure; } });
    const fs = createS3FuseFileSystem({ transport: client, bucket: 'bucket' });
    try { await assert.rejects(fs.lookup(fs.root, bytes('file')), { code: expected, cause: failure }); }
    finally { await fs.destroy(); }
});

for (const operation of ['getattr', 'setattr'] as const) test(`S3 reconstructs prefixed-root metadata before ${operation}`, async () => {
    const { fs, client } = fixture({ prefix: 'scope' });
    await fs.setattr!(fs.root, { atimeNs: -123500000n, mtimeNs: 456250000n });
    await fs.destroy();
    const reopened = createS3FuseFileSystem({ transport: client, bucket: 'bucket', prefix: 'scope' });
    try {
        if (operation === 'setattr') await reopened.setattr!(reopened.root, { mtimeNs: 789500000n });
        const attr = await reopened.getattr(reopened.root);
        assert.equal(attr.atimeNs, -123500000n);
        assert.equal(attr.mtimeNs, operation === 'setattr' ? 789500000n : 456250000n);
    } finally { await reopened.destroy(); }
});

for (const operation of ['getattr', 'setattr'] as const) test(`S3 rejects a nonempty prefixed-root marker before ${operation}`, async () => {
    const { fs, client } = fixture({ prefix: 'scope' });
    await client.putObject({ Bucket: 'bucket', Key: 'scope/', Body: bytes('retained marker content') });
    const start = client.requests.length;
    try {
        await assert.rejects(operation === 'getattr' ? fs.getattr(fs.root) : fs.setattr!(fs.root, { mtimeNs: 123000000n }), { code: 'ENOTSUP' });
        assert.equal(client.requests.slice(start).some(request => request.operation === 'putObject'), false);
        assert.deepEqual((await client.getObject({ Bucket: 'bucket', Key: 'scope/' })).Body, bytes('retained marker content'));
    } finally { await fs.destroy(); }
});

test('raw S3 namespace lookup follows empty truncated existence pages', async () => {
    const { fs, client } = fixture({ prefix: 'mount' });
    await client.putObject({ Bucket: 'bucket', Key: 'mount/implicit/child', Body: bytes('child') });
    const list = client.listObjectsV2.bind(client);
    let pages = 0;
    client.listObjectsV2 = async (input, options) => {
        if (input.Prefix === 'mount/implicit/') {
            pages++;
            if (!input.ContinuationToken) return { Contents: [], IsTruncated: true, NextContinuationToken: 'empty-first' };
            if (input.ContinuationToken === 'empty-first') {
                const next = { ...input };
                delete next.ContinuationToken;
                return list(next, options);
            }
        }
        return list(input, options);
    };
    try {
        assert.equal((await statFusePath(fs, '/implicit')).type, 'directory');
        assert.equal(pages, 2);
        assert.deepEqual(await readFuseFile(fs, '/implicit/child'), bytes('child'));
    } finally { await fs.destroy(); }
});

for (const suffix of ['/', '/child']) test('raw S3 namespace rejects file/prefix collision ' + suffix, async () => {
    const { fs, client } = fixture({ prefix: 'mount' });
    await client.putObject({ Bucket: 'bucket', Key: 'mount/collision', Body: bytes('file') });
    await client.putObject({ Bucket: 'bucket', Key: 'mount/collision' + suffix, Body: suffix === '/' ? new Uint8Array() : bytes('child') });
    try {
        await assert.rejects(statFusePath(fs, '/collision'), { code: 'ENOTSUP' });
        await assert.rejects(readFuseFile(fs, '/collision/child'), { code: 'ENOTSUP' });
        await assert.rejects(removeFusePath(fs, '/collision', { recursive: true }), { code: 'ENOTSUP' });
        assert.equal(client.requests.some(request => request.operation === 'deleteObject'), false);
        assert.deepEqual((await client.getObject({ Bucket: 'bucket', Key: 'mount/collision' })).Body, bytes('file'));
    } finally { await fs.destroy(); }
});

test('raw S3 namespace refuses a directory marker containing bytes', async () => {
    const { fs, client } = fixture();
    await client.putObject({ Bucket: 'bucket', Key: 'directory/', Body: bytes('keep') });
    try {
        await assert.rejects(statFusePath(fs, '/directory'), { code: 'ENOTSUP' });
        await assert.rejects(rmdirFusePath(fs, '/directory'), { code: 'ENOTSUP' });
        assert.equal(client.requests.some(request => request.operation === 'deleteObject'), false);
        assert.deepEqual((await client.getObject({ Bucket: 'bucket', Key: 'directory/' })).Body, bytes('keep'));
    } finally { await fs.destroy(); }
});

test('raw S3 namespace preflights nonempty nested markers before recursive deletion', async () => {
    const { fs, client } = fixture();
    for (const [Key, value] of [['tree/', ''], ['tree/first', 'first'], ['tree/nonempty/', 'keep']] as const) {
        await client.putObject({ Bucket: 'bucket', Key, Body: bytes(value) });
    }
    try {
        await assert.rejects(removeFusePath(fs, '/tree', { recursive: true }), { code: 'ENOTSUP' });
        assert.equal(client.requests.some(request => request.operation === 'deleteObject'), false);
        assert.deepEqual((await client.getObject({ Bucket: 'bucket', Key: 'tree/nonempty/' })).Body, bytes('keep'));
        assert.deepEqual((await client.getObject({ Bucket: 'bucket', Key: 'tree/first' })).Body, bytes('first'));
    } finally { await fs.destroy(); }
});

test('raw S3 namespace admits a file at the 1024-byte object-key boundary', async () => {
    const { fs, client } = fixture({ prefix: 'mount' });
    const directory = '/' + ['a'.repeat(255), 'b'.repeat(255), 'c'.repeat(255)].join('/');
    const filename = directory + '/' + 'z'.repeat(250);
    assert.equal(bytes('mount' + filename).length, 1024);
    try {
        await mkdirFusePath(fs, directory, { recursive: true });
        await writeFuseFile(fs, filename, bytes('boundary'));
        assert.deepEqual(await readFuseFile(fs, filename), bytes('boundary'));
        for (const { input } of client.requests) {
            if ('Key' in input) assert.ok(bytes(input.Key).length <= 1024);
            if ('Prefix' in input && input.Prefix !== undefined) assert.ok(bytes(input.Prefix).length <= 1024);
        }
    } finally { await fs.destroy(); }
});

test('raw S3 namespace rejects a directory marker beyond the 1024-byte object-key boundary', async () => {
    const { fs, client } = fixture({ prefix: 'mount' });
    const directory = '/' + ['a'.repeat(255), 'b'.repeat(255), 'c'.repeat(255)].join('/');
    const maximum = directory + '/' + 'y'.repeat(249), excessive = maximum + 'y';
    assert.equal(bytes('mount' + maximum + '/').length, 1024);
    try {
        await mkdirFusePath(fs, maximum, { recursive: true });
        assert.equal((await statFusePath(fs, maximum)).type, 'directory');
        const before = client.requests.length;
        await assert.rejects(mkdirFusePath(fs, excessive), { code: 'ENAMETOOLONG' });
        assert.equal(client.requests.slice(before).some(request => request.operation === 'putObject'), false);
        for (const { input } of client.requests) {
            if ('Key' in input) assert.ok(bytes(input.Key).length <= 1024);
            if ('Prefix' in input && input.Prefix !== undefined) assert.ok(bytes(input.Prefix).length <= 1024);
        }
    } finally { await fs.destroy(); }
});
