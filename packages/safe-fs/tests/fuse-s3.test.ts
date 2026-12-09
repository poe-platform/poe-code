import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createS3FuseFileSystem } from '../src/fs/s3/fuse.js';
import { MockS3Client } from '../src/fs/s3/mock.js';
import { readFuseFile, writeFuseFile, readFuseDirectory, openFuseFile } from '../src/fs/fuse-runtime.js';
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
