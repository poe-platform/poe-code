import { mkdirFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createTrackedMemoryFuseFileSystem as createMemoryFuseFileSystem, memoryUsage as usage } from "./helpers/memory-ledger.js";
import { readFuseFile, resolveFusePath } from "../src/fs/fuse-runtime.js";
import type { FuseFileSystem, FuseInode } from "../src/contracts/fuse.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const code = (value: string) => (error: unknown) => (error as {
    code?: string;
})?.code === value;
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(accept => { resolve = accept; });
    return { promise, resolve };
}
async function fixture() {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/file", bytes("abcd"));
    return fs;
}
test("native reads and readlink results do not grant mutable access to stored bytes", async () => {
    const fs = await fixture();
    await symlinkFusePath(fs, "/dir/file", "/link");
    const core = fs;
    const before = usage(fs);
    const file = await resolveFusePath(core, "/dir/file");
    const link = await core.lookup(core.root, bytes("link"));
    const fh = await core.open(file.ino);
    try {
        const data = await core.read(file.ino, fh, 0n, 4);
        data.fill(120);
        assert.equal(text(await core.read(file.ino, fh, 0n, 4)), "abcd");
        const target = await core.readlink(link.ino);
        target.fill(120);
        assert.equal(text(await core.readlink(link.ino)), "/dir/file");
    }
    finally {
        await core.release(file.ino, fh);
        await file.forget();
        await core.forget(link.ino, 1);
    }
    assert.deepEqual(usage(fs), before);
});
test("whole-file assembly owns short reads before a backend reuses its buffer", async () => {
    const fs = await fixture();
    const core = fs;
    const before = usage(fs);
    const scratch = new Uint8Array(2);
    const reused: FuseFileSystem = { ...core, async read(_ino, _fh, offset) {
            if (offset >= 4n)
                return new Uint8Array();
            scratch.set(offset === 0n ? bytes("ab") : bytes("cd"));
            return scratch;
        } };
    const result = await readFuseFile(reused, "/dir/file");
    scratch.fill(120);
    assert.equal(text(result), "abcd");
    assert.deepEqual(usage(fs), before);
});
test("a single whole-file chunk stays owned through EOF and release", async () => {
    const fs = await fixture(), core = fs;
    const before = usage(fs), scratch = bytes("abcd");
    let released = false;
    const reused: FuseFileSystem = { ...core,
        async read(_ino, _fh, offset) {
            if (offset === 0n)
                return scratch;
            scratch.fill(120);
            return new Uint8Array();
        },
        async release(...args) {
            scratch.fill(121);
            await core.release(...args);
            released = true;
        },
    };
    const result = await readFuseFile(reused, "/dir/file");
    assert.equal(text(result), "abcd");
    assert.equal(released, true);
    assert.notEqual(result, scratch);
    assert.deepEqual(usage(fs), before);
});
test("an in-flight lookup keeps the caller's original final-symlink policy", async () => {
    const fs = await fixture();
    await symlinkFusePath(fs, "/dir/file", "/link");
    const core = fs;
    const entered = deferred(), resume = deferred();
    const delayed: FuseFileSystem = { ...core, async lookup(...args) {
            const entry = await core.lookup(...args);
            if (text(args[1]) === "link") {
                entered.resolve();
                await resume.promise;
            }
            return entry;
        } };
    const before = usage(fs);
    const options = { followFinal: false };
    const pending = resolveFusePath(delayed, "/link", options);
    await entered.promise;
    options.followFinal = true;
    resume.resolve();
    const entry = await pending;
    try {
        assert.equal(entry.attr.type, "symlink");
    }
    finally {
        await entry.forget();
    }
    assert.deepEqual(usage(fs), before);
});
test("cross-instance handle rejection leaves the legitimate owner's handle live", async () => {
    const first = await fixture(), second = await fixture();
    const a = first, b = second;
    const left = await resolveFusePath(a, "/dir/file"), right = await resolveFusePath(b, "/dir/file");
    const fh = await a.open(left.ino);
    try {
        await assert.rejects(b.read(right.ino, fh, 0n, 4), code("EBADF"));
        await assert.rejects(b.release(right.ino, fh), code("EBADF"));
        assert.equal(text(await a.read(left.ino, fh, 0n, 4)), "abcd");
    }
    finally {
        await a.release(left.ino, fh);
        await left.forget();
        await right.forget();
    }
});
test("successful reads report release failure but still forget every lookup", async () => {
    const fs = await fixture(), core = fs;
    const before = usage(fs), failure = new Error("release failed after cleanup");
    let forgotten = 0;
    const failing: FuseFileSystem = { ...core,
        async release(...args) { await core.release(...args); throw failure; },
        async forget(...args) { forgotten++; await core.forget(...args); },
    };
    await assert.rejects(readFuseFile(failing, "/dir/file"), error => error === failure);
    assert.equal(forgotten, 2);
    assert.deepEqual(usage(fs), before);
});
test("read failure stays primary when release also fails, with lookups still released", async () => {
    const fs = await fixture(), core = fs;
    const before = usage(fs), readFailure = new Error("read failed"), releaseFailure = new Error("release failed");
    let forgotten = 0;
    const failing: FuseFileSystem = { ...core,
        async read() { throw readFailure; },
        async release(...args) { await core.release(...args); throw releaseFailure; },
        async forget(...args) { forgotten++; await core.forget(...args); },
    };
    await assert.rejects(readFuseFile(failing, "/dir/file"), error => error === readFailure);
    assert.equal(forgotten, 2);
    assert.deepEqual(usage(fs), before);
});
test("one synchronous forget failure cannot prevent cleanup attempts for other lookups", async () => {
    const fs = await fixture(), core = fs;
    const before = usage(fs), failure = new Error("synchronous forget failure");
    const acquired: FuseInode[] = [], forgotten: FuseInode[] = [], completed = new Set<FuseInode>();
    const failing: FuseFileSystem = { ...core,
        async lookup(...args) { const entry = await core.lookup(...args); acquired.push(entry.ino); return entry; },
        forget(ino, count) {
            forgotten.push(ino);
            if (ino === acquired[1])
                throw failure;
            return core.forget(ino, count).then(() => { completed.add(ino); });
        },
    };
    try {
        await assert.rejects(readFuseFile(failing, "/dir/file"), error => error === failure);
        assert.equal(forgotten.length, 2);
        assert.equal(completed.has(acquired[0]!), true);
    }
    finally {
        for (const ino of acquired)
            if (!completed.has(ino))
                await core.forget(ino, 1);
    }
    assert.deepEqual(usage(fs), before);
});
test("relative and absolute named symlinks cannot escape a retained traversal root", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/jail");
    await writeFuseFile(fs, "/outside", bytes("secret"));
    await symlinkFusePath(fs, "../outside", "/jail/relative");
    await symlinkFusePath(fs, "/outside", "/jail/absolute");
    const core = fs, root = await core.lookup(core.root, bytes("jail"));
    const before = usage(fs);
    try {
        for (const path of ["/relative", "/absolute", "/../../outside"]) {
            await assert.rejects(resolveFusePath(core, path, { root: root.ino }), code(path === "/absolute" ? "ENOENT" : "EACCES"));
            assert.deepEqual(usage(fs), before);
        }
        await writeFuseFile(fs, "/jail/outside", bytes("public"));
        const after = usage(fs);
        for (const path of ["/relative", "/../../outside"]) {
            await assert.rejects(resolveFusePath(core, path, { root: root.ino }), code("EACCES"));
            assert.deepEqual(usage(fs), after);
        }
        for (const path of ["/absolute", "/outside"]) {
            const entry = await resolveFusePath(core, path, { root: root.ino });
            const fh = await core.open(entry.ino);
            try {
                assert.equal(text(await core.read(entry.ino, fh, 0n, 6)), "public");
            }
            finally {
                await core.release(entry.ino, fh);
                await entry.forget();
            }
        }
    }
    finally {
        await core.forget(root.ino, 1);
    }
});
