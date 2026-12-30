import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { toByteSource } from '../src/contracts/io.js';
const bytes = (value: string) => new TextEncoder().encode(value);
test('concurrent creation stays charged while a publication producer is suspended', async () => {
    const backing = createMemoryFuseFileSystem();
    delete backing.readAll;
    await writeFuseFile(backing, '/source', bytes('value'));
    const core = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
    let resume!: () => void, enter!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const publishing = core.publish!(core.root, bytes('copy'), { async *[Symbol.asyncIterator]() {
            enter();
            await gate;
            yield await readFuseFile(core, '/source');
        } }, { expected: null });
    await entered;
    const creating = await core.create!(core.root, bytes('new'), { flag: 'wx' });
    const rejected = assert.rejects(publishing, { code: 'EMFILE' });
    resume();
    try {
        await rejected;
        await core.release(creating.ino, creating.fh);
        await core.forget(creating.ino, 1);
        assert.deepEqual(await readFuseFile(core, '/source'), bytes('value'));
        await assert.rejects(core.lookup(core.root, bytes('copy')), { code: 'ENOENT' });
    }
    finally {
        await core.destroy();
    }
});
test('creation rejected by per-file policy retires its cleanup lease', async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, '/file', bytes('12345'));
    const core = createQuotaFuseFileSystem(backing, { maxFileBytes: 4 });
    let retired = false;
    const create = backing.create!;
    backing.create = async (...args) => {
        const entry = await create(...args);
        return { ...entry, cleanup: { remove: async () => { throw new Error('must not remove caller data'); }, close: async () => { retired = true; } } };
    };
    try {
        await assert.rejects(core.create!(core.root, bytes('file'), { flag: 'a' }), { code: 'EFBIG' });
        assert.equal(retired, true);
        assert.deepEqual(await readFuseFile(backing, '/file'), bytes('12345'));
    }
    finally {
        await core.destroy();
    }
});
test('native quota snapshots inherited limits before callers can mutate them', async () => {
    const backing = createMemoryFuseFileSystem();
    const limits = { maxOpenFiles: 0, maxFileBytes: 0 };
    const core = createQuotaFuseFileSystem(backing, Object.create(limits));
    limits.maxOpenFiles = 10;
    limits.maxFileBytes = 10;
    try {
        await assert.rejects(core.create!(core.root, bytes('new'), { flag: 'wx' }), { code: 'EMFILE' });
        await assert.rejects(core.publish!(core.root, bytes('new'), toByteSource('x'), { expected: null }), { code: 'EFBIG' });
    }
    finally {
        await core.destroy();
    }
});
test('native quota holds open-file admission until backing release settles', async () => {
    const backing = createMemoryFuseFileSystem();
    const core = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
    const file = await core.createAnonymous!(core.root, 0o600);
    let resume!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const release = backing.release;
    backing.release = async (...args) => { entered(); await gate; await release(...args); };
    const closing = core.release(file.ino, file.fh);
    try {
        await started;
        await assert.rejects(core.open(file.ino), { code: 'EMFILE' });
        resume();
        await closing;
        await core.release(file.ino, await core.open(file.ino));
    }
    finally {
        resume();
        await closing;
        await core.destroy();
    }
});
test('native quota reserves concurrent opens before acquiring backing handles', async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, '/file', bytes('1234'));
    const core = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
    const entry = await core.lookup(core.root, bytes('file'));
    try {
        const results = await Promise.allSettled([core.open(entry.ino), core.open(entry.ino)]);
        assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code, 'EMFILE');
        await assert.rejects(core.create!(core.root, bytes('new'), { flag: 'wx' }), { code: 'EMFILE' });
        await assert.rejects(core.createAnonymous!(core.root, 0o600), { code: 'EMFILE' });
        await assert.rejects(backing.lookup(backing.root, bytes('new')), { code: 'ENOENT' });
        for (const result of results)
            if (result.status === 'fulfilled')
                await core.release(entry.ino, result.value);
        const fh = await core.open(entry.ino);
        await core.release(entry.ino, fh);
    }
    finally {
        await core.destroy();
    }
});
test('native quota frees admission after failed open and failed release', async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, '/file', bytes('1234'));
    const core = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
    const entry = await core.lookup(core.root, bytes('file'));
    const open = backing.open, release = backing.release;
    try {
        backing.open = async () => { throw new Error('open failure'); };
        await assert.rejects(core.open(entry.ino), /open failure/);
        backing.open = open;
        const fh = await core.open(entry.ino);
        backing.release = async (...args) => { await release(...args); throw new Error('release failure'); };
        await assert.rejects(core.release(entry.ino, fh), /release failure/);
        backing.release = release;
        await core.release(entry.ino, await core.open(entry.ino));
    }
    finally {
        await core.destroy();
    }
});
test('native quota enforces per-file bytes on open, write, append, truncate and publication', async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, '/large', bytes('12345'));
    const core = createQuotaFuseFileSystem(backing, { maxFileBytes: 4 });
    try {
        const large = await core.lookup(core.root, bytes('large'));
        await assert.rejects(core.open(large.ino), { code: 'EFBIG' });
        const file = await core.create!(core.root, bytes('file'), { flag: 'wx' });
        await core.write!(file.ino, file.fh, 0n, bytes('1234'));
        await assert.rejects(core.write!(file.ino, file.fh, 4n, bytes('!')), { code: 'EFBIG' });
        await assert.rejects(core.append!(file.ino, file.fh, bytes('!')), { code: 'EFBIG' });
        await assert.rejects(core.setattr!(file.ino, { size: 5n }, file.fh), { code: 'EFBIG' });
        await assert.rejects(core.publish!(core.root, bytes('published'), toByteSource('12345'), { expected: null }), { code: 'EFBIG' });
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
    }
    finally {
        await core.destroy();
    }
});
