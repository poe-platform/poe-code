import { statFusePath } from '../src/fs/fuse-runtime.js';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/index.js';
import { readFuseFile, readFuseFileStream, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { toByteSource } from '../src/contracts/io.js';
import { FsError } from '../src/contracts/errors.js';
const bytes = (value: string) => new TextEncoder().encode(value);
for (const retention of ['lookup', 'release', 'forget'] as const) {
    test(`ordinary quota publication accounts producer retention during ${retention}`, async () => {
        const raw = createMemoryFuseFileSystem();
        const core = createQuotaFuseFileSystem((raw), { maxBytes: 4 });
        let resume!: () => void;
        const gate = new Promise<void>(resolve => { resume = resolve; });
        let closing: Promise<void> | undefined;
        try {
            await writeFuseFile(core, '/file', bytes('1234'));
            const original = await core.lookup(core.root, bytes('file'));
            await core.forget(original.ino, 1);
            const source = { async *[Symbol.asyncIterator]() {
                    const held = await core.lookup(core.root, bytes('file'));
                    if (retention === 'release') {
                        const fh = await core.open(held.ino);
                        await core.forget(held.ino, 1);
                        const release = raw.release;
                        raw.release = async (...args) => { await gate; await release(...args); };
                        closing = core.release(held.ino, fh);
                    }
                    else if (retention === 'forget') {
                        const forget = raw.forget;
                        raw.forget = async (...args) => { await gate; await forget(...args); };
                        closing = core.forget(held.ino, 1);
                    }
                    yield bytes('x');
                } };
            await assert.rejects(core.publish!(core.root, bytes('file'), source, {
                expected: original.attr.revision!,
            }), { code: 'ENOSPC' });
            resume();
            await closing;
            assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
        }
        finally {
            resume();
            await closing;
            await core.destroy();
        }
    });
}
function fixture(maxBytes: number) {
    const raw = createMemoryFuseFileSystem();
    const core = createQuotaFuseFileSystem((raw), { maxBytes });
    return { raw, core };
}
test('quota FUSE writes through retained authority and charges hardlink aliases', async () => {
    const { raw, core } = fixture(6);
    assert.equal('readFile' in raw, false);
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
    const raw = createMemoryFuseFileSystem(), backing = raw;
    backing.write = async () => {
        const entry = await backing.lookup(backing.root, bytes('file'));
        const replacement = await backing.publish!(backing.root, bytes('file'), toByteSource('other'), { expected: entry.attr.revision! });
        await backing.forget(entry.ino, 1);
        await backing.forget(replacement.ino, 1);
        throw Object.assign(new Error('quota exceeded'), { code: 'ENOSPC' });
    };
    const core = createQuotaFuseFileSystem((raw), { maxBytes: 10 });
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
    await assert.rejects(statFusePath(raw, '/owned'), { code: 'ENOENT' });
});
for (const anonymous of [false, true])
    test(`quota mutation drains a closing ${anonymous ? 'anonymous' : 'linked'} handle before accounting`, async () => {
        const { raw, core } = fixture(4);
        const file = anonymous ? await core.createAnonymous!(core.root, 0o600)
            : await core.create!(core.root, bytes('source'), { flag: 'wx' });
        await core.write!(file.ino, file.fh, 0n, bytes('1234'));
        await core.forget(file.ino, 1);
        let enter!: () => void, resume!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        const gate = new Promise<void>(resolve => { resume = resolve; });
        const release = raw.release;
        raw.release = async (ino, fh) => {
            if (fh === file.fh) {
                enter();
                await gate;
            }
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
            if (anonymous)
                assert.deepEqual(result, { ok: true });
            else {
                assert.ok('error' in result);
                assert.equal((result.error as {
                    code?: string;
                }).code, 'ENOSPC');
            }
        }
        finally {
            resume();
            await closing;
            await outcome;
            await core.destroy();
        }
    });
test('quota release preserves a falsey close failure and retires its accounting', async () => {
    const { raw, core } = fixture(4);
    const file = await core.createAnonymous!(core.root, 0o600);
    await core.write!(file.ino, file.fh, 0n, bytes('1234'));
    await core.forget(file.ino, 1);
    const release = raw.release;
    raw.release = async (ino, fh) => { await release(ino, fh); if (fh === file.fh)
        throw false; };
    await assert.rejects(core.release(file.ino, file.fh), error => error === false);
    await writeFuseFile(core, '/new', bytes('1234'));
    await core.destroy();
});
for (const retention of ['lookup', 'handle'] as const)
    for (const contents of ['', 'x']) {
        test(`quota backup snapshot charges the detached original retained by ${retention} for ${contents.length} new bytes`, async () => {
            const { core } = fixture(7);
            await writeFuseFile(core, '/file', bytes('1234'));
            const original = await core.lookup(core.root, bytes('file'));
            const fh = retention === 'handle' ? await core.open(original.ino) : undefined;
            if (fh)
                await core.forget(original.ino, 1);
            let acquired = false;
            const source = { async *[Symbol.asyncIterator]() { acquired = true; if (contents)
                    yield bytes(contents); } };
            try {
                await assert.rejects(core.publish!(core.root, bytes('file'), source, {
                    expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
                }), { code: 'ENOSPC' });
                assert.equal(acquired, false);
                assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
                await assert.rejects(core.lookup(core.root, bytes('backup')), { code: 'ENOENT' });
                if (fh)
                    assert.deepEqual(await core.read(original.ino, fh, 0n, 4), bytes('1234'));
            }
            finally {
                await core.destroy();
            }
        });
    }
test('quota backup snapshot releases the detached original charge after its final handle closes', async () => {
    const { core } = fixture(9);
    try {
        await writeFuseFile(core, '/file', bytes('1234'));
        const original = await core.lookup(core.root, bytes('file'));
        const fh = await core.open(original.ino);
        await core.forget(original.ino, 1);
        const published = await core.publish!(core.root, bytes('file'), toByteSource('x'), {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        });
        await core.forget(published.ino, 1);
        await assert.rejects(writeFuseFile(core, '/extra', bytes('!')), { code: 'ENOSPC' });
        await core.release(original.ino, fh);
        await writeFuseFile(core, '/extra', bytes('1234'));
        assert.deepEqual(await readFuseFile(core, '/backup'), bytes('1234'));
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('x'));
    }
    finally {
        await core.destroy();
    }
});
test('quota backup snapshot counts surviving hardlinks without duplicating retained charges', async () => {
    const { core } = fixture(10);
    try {
        await writeFuseFile(core, '/file', bytes('1234'));
        const original = await core.lookup(core.root, bytes('file'));
        const alias = await core.link!(original.ino, core.root, bytes('alias'));
        await core.forget(alias.ino, 1);
        const published = await core.publish!(core.root, bytes('file'), toByteSource('x'), {
            expected: alias.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        });
        await core.forget(published.ino, 1);
        const fh = await core.open(original.ino, { access: 'readwrite' });
        await core.append!(original.ino, fh, bytes('!'));
        await assert.rejects(core.append!(original.ino, fh, bytes('?')), { code: 'ENOSPC' });
        assert.deepEqual(await readFuseFile(core, '/alias'), bytes('1234!'));
        assert.deepEqual(await readFuseFile(core, '/backup'), bytes('1234'));
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('x'));
    }
    finally {
        await core.destroy();
    }
});
for (const aliasesOriginal of [false, true]) {
    test(`quota backup replacement credits removed entries when backup aliases original=${aliasesOriginal}`, async () => {
        const { core } = fixture(aliasesOriginal ? 9 : 10);
        try {
            await writeFuseFile(core, '/file', bytes('1234'));
            const original = await core.lookup(core.root, bytes('file'));
            const backup = aliasesOriginal ? await core.link!(original.ino, core.root, bytes('backup'))
                : await core.publish!(core.root, bytes('backup'), toByteSource('123456'), { expected: null });
            await core.forget(backup.ino, 1);
            const current = await core.lookup(core.root, bytes('file'));
            await core.forget(current.ino, 1);
            const published = await core.publish!(core.root, bytes('file'), toByteSource('x'), {
                expected: current.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: backup.attr.revision! },
            });
            await core.forget(published.ino, 1);
            assert.deepEqual(await readFuseFile(core, '/backup'), bytes('1234'));
            assert.deepEqual(await readFuseFile(core, '/file'), bytes('x'));
            await assert.rejects(writeFuseFile(core, '/extra', bytes(aliasesOriginal ? '!' : '!!')), { code: 'ENOSPC' });
            await core.forget(original.ino, 1);
            await writeFuseFile(core, '/extra', bytes('1234'));
        }
        finally {
            await core.destroy();
        }
    });
}
test('quota forwards unsupported backup refusal without consuming or changing the namespace', async () => {
    const raw = createMemoryFuseFileSystem(), backing = raw;
    await writeFuseFile(backing, '/file', bytes('before'));
    backing.publish = async () => { throw new FsError('ENOTSUP'); };
    const core = createQuotaFuseFileSystem((raw), { maxBytes: 100 });
    let acquired = false;
    try {
        const original = await core.lookup(core.root, bytes('file'));
        await assert.rejects(core.publish!(core.root, bytes('file'), { async *[Symbol.asyncIterator]() { acquired = true; yield bytes('after'); } }, {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        }), { code: 'ENOTSUP' });
        assert.equal(acquired, false);
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('before'));
        await assert.rejects(core.lookup(core.root, bytes('backup')), { code: 'ENOENT' });
    }
    finally {
        await core.destroy();
    }
});
test('quota snapshots the backup name before accounting can yield to its owner', async () => {
    const raw = createMemoryFuseFileSystem(), backing = raw;
    await writeFuseFile(backing, '/file', bytes('1234'));
    await writeFuseFile(backing, '/backup', bytes('123456'));
    const name = bytes('backup'), lookup = backing.lookup;
    let backupLookups = 0, acquired = false;
    backing.lookup = async (...args) => {
        const entry = await lookup(...args);
        if (new TextDecoder().decode(args[1]) === 'backup' && ++backupLookups === 2)
            name.set(bytes('absent'));
        return entry;
    };
    const core = createQuotaFuseFileSystem((raw), { maxBytes: 10 });
    try {
        const original = await core.lookup(core.root, bytes('file'));
        await assert.rejects(core.publish!(core.root, bytes('file'), { async *[Symbol.asyncIterator]() { acquired = true; yield bytes('x'); } }, {
            expected: original.attr.revision!, backup: { parent: core.root, name, expected: null },
        }), { code: 'EEXIST' });
        assert.equal(acquired, false);
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
        assert.deepEqual(await readFuseFile(core, '/backup'), bytes('123456'));
        await assert.rejects(core.lookup(core.root, bytes('absent')), { code: 'ENOENT' });
    }
    finally {
        await core.destroy();
    }
});
for (const race of ['before', 'source', 'backup'] as const) {
    test(`quota backup publication preserves guarded refusal when mutation occurs ${race}`, async () => {
        const { raw, core } = fixture(100);
        try {
            await writeFuseFile(core, '/file', bytes('before'));
            const original = await core.lookup(core.root, bytes('file'));
            if (race === 'before')
                await writeFuseFile(raw, '/file', bytes('racer'));
            let acquired = false, closed = false;
            const source = { async *[Symbol.asyncIterator]() {
                    acquired = true;
                    try {
                        if (race !== 'before')
                            await writeFuseFile(raw, race === 'source' ? '/file' : '/backup', bytes('racer'));
                        yield bytes('after');
                    }
                    finally {
                        closed = true;
                    }
                } };
            await assert.rejects(core.publish!(core.root, bytes('file'), source, {
                expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
            }), { code: race === 'backup' ? 'EEXIST' : 'EAGAIN' });
            assert.equal(closed, acquired);
            assert.deepEqual(await readFuseFile(core, '/file'), bytes(race === 'backup' ? 'before' : 'racer'));
            if (race === 'backup')
                assert.deepEqual(await readFuseFile(core, '/backup'), bytes('racer'));
            else
                await assert.rejects(core.lookup(core.root, bytes('backup')), { code: 'ENOENT' });
        }
        finally {
            await core.destroy();
        }
    });
}
test('quota backup publication can finish and release a reader on the replaced inode', async () => {
    const { core } = fixture(12);
    try {
        await writeFuseFile(core, '/file', bytes('1234'));
        const original = await core.lookup(core.root, bytes('file'));
        const source = readFuseFileStream(core, '/file');
        const published = await core.publish!(core.root, bytes('file'), source, {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        });
        await core.forget(original.ino, 1);
        await core.forget(published.ino, 1);
        await writeFuseFile(core, '/extra', bytes('1234'));
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
        assert.deepEqual(await readFuseFile(core, '/backup'), bytes('1234'));
    }
    finally {
        await core.destroy();
    }
}, 1000);
test('quota backup accounts an original newly retained by the producer before commit', async () => {
    const { core } = fixture(5);
    try {
        await writeFuseFile(core, '/file', bytes('1234'));
        const original = await core.lookup(core.root, bytes('file'));
        await core.forget(original.ino, 1);
        const source = { async *[Symbol.asyncIterator]() { await core.lookup(core.root, bytes('file')); yield bytes('x'); } };
        await assert.rejects(core.publish!(core.root, bytes('file'), source, {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        }), { code: 'ENOSPC' });
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
        await assert.rejects(core.lookup(core.root, bytes('backup')), { code: 'ENOENT' });
    }
    finally {
        await core.destroy();
    }
});
test('quota backup can consume and retire the original reader at the exact final quota', async () => {
    const { core } = fixture(8);
    try {
        await writeFuseFile(core, '/file', bytes('1234'));
        const original = await core.lookup(core.root, bytes('file'));
        await core.forget(original.ino, 1);
        const published = await core.publish!(core.root, bytes('file'), readFuseFileStream(core, '/file'), {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        });
        await core.forget(published.ino, 1);
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
        assert.deepEqual(await readFuseFile(core, '/backup'), bytes('1234'));
    }
    finally {
        await core.destroy();
    }
}, 1000);
test('quota backup checks retention acquired after final producer accounting', async () => {
    const { raw, core } = fixture(5);
    try {
        await writeFuseFile(core, '/file', bytes('1234'));
        const original = await core.lookup(core.root, bytes('file'));
        await core.forget(original.ino, 1);
        const backing = raw, publish = backing.publish!;
        backing.publish = (parent, name, source, controls) => publish(parent, name, { async *[Symbol.asyncIterator]() {
                yield* source;
                await core.lookup(core.root, bytes('file'));
            } }, controls);
        await assert.rejects(core.publish!(core.root, bytes('file'), toByteSource('x'), {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        }), { code: 'ENOSPC' });
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
        await assert.rejects(core.lookup(core.root, bytes('backup')), { code: 'ENOENT' });
    }
    finally {
        await core.destroy();
    }
});
test('quota refuses backup publication without synchronous backend inspection', async () => {
    const raw = createMemoryFuseFileSystem();
    await writeFuseFile(raw, '/file', bytes('before'));
    const core = createQuotaFuseFileSystem(new Proxy(raw, {}), { maxBytes: 100 });
    let acquired = false;
    try {
        const original = await core.lookup(core.root, bytes('file'));
        await assert.rejects(core.publish!(core.root, bytes('file'), { async *[Symbol.asyncIterator]() { acquired = true; yield bytes('after'); } }, {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        }), { code: 'ENOTSUP' });
        assert.equal(acquired, false);
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('before'));
        await assert.rejects(core.lookup(core.root, bytes('backup')), { code: 'ENOENT' });
    }
    finally {
        await core.destroy();
    }
});
for (const cleanup of ['release', 'forget'] as const)
    for (const maxBytes of [5, 12])
        test(`quota backup accounts a producer-started ${cleanup} at quota ${maxBytes}`, async () => {
            const { raw, core } = fixture(maxBytes);
            let resume!: () => void, enter!: () => void;
            const gate = new Promise<void>(resolve => { resume = resolve; });
            const entered = new Promise<void>(resolve => { enter = resolve; });
            let closing: Promise<void> | undefined;
            try {
                await writeFuseFile(core, '/file', bytes('1234'));
                const original = await core.lookup(core.root, bytes('file'));
                await core.forget(original.ino, 1);
                const source = { async *[Symbol.asyncIterator]() {
                        const held = await core.lookup(core.root, bytes('file'));
                        if (cleanup === 'release') {
                            const fh = await core.open(held.ino);
                            await core.forget(held.ino, 1);
                            const release = raw.release;
                            raw.release = async (...args) => { enter(); await gate; await release(...args); };
                            closing = core.release(held.ino, fh);
                        }
                        else {
                            const forget = raw.forget;
                            raw.forget = async (...args) => { enter(); await gate; await forget(...args); };
                            closing = core.forget(held.ino, 1);
                        }
                        await entered;
                        yield bytes('x');
                    } };
                const publishing = core.publish!(core.root, bytes('file'), source, {
                    expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
                });
                if (maxBytes === 5)
                    await assert.rejects(publishing, { code: 'ENOSPC' });
                const published = maxBytes === 5 ? undefined : await publishing;
                resume();
                await closing;
                if (published)
                    await core.forget(published.ino, 1);
                assert.deepEqual(await readFuseFile(core, '/file'), bytes(maxBytes === 5 ? '1234' : 'x'));
                if (maxBytes === 5)
                    await assert.rejects(core.lookup(core.root, bytes('backup')), { code: 'ENOENT' });
                else
                    assert.deepEqual(await readFuseFile(core, '/backup'), bytes('1234'));
            }
            finally {
                resume();
                await closing;
                await core.destroy();
            }
        }, 1000);
test('quota backup drains a forget already pending before publication accounting', async () => {
    const { raw, core } = fixture(5);
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    let closing: Promise<void> | undefined;
    let publishing: Promise<unknown> | undefined;
    try {
        await writeFuseFile(core, '/file', bytes('1234'));
        const original = await core.lookup(core.root, bytes('file'));
        const forget = raw.forget;
        let first = true;
        raw.forget = async (...args) => {
            if (first) {
                first = false;
                await gate;
            }
            await forget(...args);
        };
        closing = core.forget(original.ino, 1);
        let settled = false;
        publishing = core.publish!(core.root, bytes('file'), toByteSource('x'), {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('backup'), expected: null },
        }).then(entry => { settled = true; return entry; }, error => { settled = true; throw error; });
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(settled, false, 'accounting must drain storage whose scope token is already retired');
        resume();
        await closing;
        await publishing;
        assert.deepEqual(await readFuseFile(core, '/file'), bytes('x'));
        assert.deepEqual(await readFuseFile(core, '/backup'), bytes('1234'));
    }
    finally {
        resume();
        await closing;
        await publishing;
        await core.destroy();
    }
}, 1000);
for (const operation of ['write', 'append', 'resize', 'symlink', 'publish'] as const) {
    test(`quota counts repeated mount aliases during ${operation}`, async () => {
        const { createMountFuseFileSystem } = await import('../src/fs/mount/fuse.js');
        const { resolveFusePath } = await import('../src/fs/fuse-runtime.js');
        const storage = createMemoryFuseFileSystem();
        const mounted = createMountFuseFileSystem([
            { path: '/', core: createMemoryFuseFileSystem(), readOnly: false },
            { path: '/left', core: storage, readOnly: false }, { path: '/right', core: storage, readOnly: false },
        ]);
        const core = createQuotaFuseFileSystem(mounted, { maxBytes: 4 });
        const parent = await resolveFusePath(core, '/left');
        try {
            if (operation === 'symlink') {
                await assert.rejects(core.symlink!(parent.ino, bytes('alias'), bytes('abc')), { code: 'ENOSPC' });
            }
            else if (operation === 'publish') {
                await assert.rejects(core.publish!(parent.ino, bytes('file'), toByteSource('abc'), { expected: null }), { code: 'ENOSPC' });
            }
            else {
                await writeFuseFile(core, '/left/file', bytes('x'));
                const file = await core.lookup(parent.ino, bytes('file'));
                const fh = await core.open(file.ino, { access: 'write' });
                try {
                    await assert.rejects(operation === 'write' ? core.write!(file.ino, fh, 0n, bytes('abc'))
                        : operation === 'append' ? core.append!(file.ino, fh, bytes('bc'))
                            : core.setattr!(file.ino, { size: 3n }, fh), { code: 'ENOSPC' });
                    assert.deepEqual(await readFuseFile(core, '/right/file'), bytes('x'));
                }
                finally {
                    await core.release(file.ino, fh);
                    await core.forget(file.ino, 1);
                }
            }
        }
        finally {
            await parent.forget();
            await core.destroy();
            await mounted.destroy();
            await storage.destroy();
        }
    });
}
test('publishing an anonymous inode transfers its retained quota charge to its first name', async () => {
    const { core } = fixture(4);
    const file = await core.createAnonymous!(core.root, 0o600);
    try {
        await core.write!(file.ino, file.fh, 0n, bytes('full'));
        const linked = await core.link!(file.ino, core.root, bytes('published'));
        await core.forget(linked.ino, 1);
        await assert.rejects(core.link!(file.ino, core.root, bytes('alias')), { code: 'ENOSPC' });
        assert.deepEqual(await readFuseFile(core, '/published'), bytes('full'));
    }
    finally {
        await core.destroy();
    }
});
for (const mutation of ['write', 'append'] as const)
    test(`quota ${mutation} survives unrelated anonymous retirement during identity checks`, async () => {
        const { core, raw } = fixture(100);
        await writeFuseFile(core, '/other', bytes('other'));
        await writeFuseFile(core, '/file', bytes('data'));
        const file = await core.lookup(core.root, bytes('file'));
        const fh = await core.open(file.ino, { access: 'readwrite' });
        const anonymous = await core.createAnonymous!(core.root, 0o600);
        await core.write!(anonymous.ino, anonymous.fh, 0n, bytes('private'));
        let enter!: () => void, resume!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        const gate = new Promise<void>(resolve => { resume = resolve; });
        const compare = raw.sameInode!;
        raw.sameInode = async (...args) => { enter(); await gate; return compare(...args); };
        const writing = mutation === 'write'
            ? core.write!(file.ino, fh, 0n, bytes('new'))
            : core.append!(file.ino, fh, bytes('!'));
        try {
            await entered;
            await core.release(anonymous.ino, anonymous.fh);
            await core.forget(anonymous.ino, 1);
            resume();
            await writing;
            assert.deepEqual(await readFuseFile(core, '/file'), bytes(mutation === 'write' ? 'newa' : 'data!'));
        }
        finally {
            resume();
            await core.destroy();
        }
    });
test('unrelated anonymous files do not multiply namespace growth charges', async () => {
    const { core } = fixture(100);
    try {
        await writeFuseFile(core, '/file', new Uint8Array());
        for (let index = 0; index < 10; index++)
            await core.createAnonymous!(core.root, 0o600);
        await writeFuseFile(core, '/file', new Uint8Array(10));
        assert.equal((await readFuseFile(core, '/file')).length, 10);
    }
    finally {
        await core.destroy();
    }
});

for (const contents of ['x', 'xx']) test(`displacement quota charges the old retained inode at its new name and ${contents.length} replacement bytes`, async () => {
    const { core } = fixture(5);
    await writeFuseFile(core, '/file', bytes('1234'));
    const original = await core.lookup(core.root, bytes('file'));
    const handle = await core.open(original.ino);
    try {
        const replacement = core.publish!(core.root, bytes('file'), toByteSource(bytes(contents)), {
            expected: original.attr.revision!, backup: { parent: core.root, name: bytes('saved'), expected: null, rename: true },
        });
        if (contents.length === 1) {
            const entry = await replacement; await core.forget(entry.ino, 1);
            assert.deepEqual(await readFuseFile(core, '/saved'), bytes('1234'));
            assert.deepEqual(await readFuseFile(core, '/file'), bytes(contents));
        } else {
            await assert.rejects(replacement, { code: 'ENOSPC' });
            await assert.rejects(core.lookup(core.root, bytes('saved')), { code: 'ENOENT' });
            assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
        }
        assert.deepEqual(await core.read(original.ino, handle, 0n, 4), bytes('1234'));
    } finally { await core.release(original.ino, handle); await core.forget(original.ino, 1); await core.destroy(); }
});
