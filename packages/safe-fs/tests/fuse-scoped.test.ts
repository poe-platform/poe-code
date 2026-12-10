import { mkdirFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { statFusePath, writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { readFuseFile, readFuseFileStream } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
for (const snapshot of [false, true])
    test(`scoped streams charge only supported read operations: snapshot=${snapshot}`, async () => {
        const backing = createMemoryFuseFileSystem();
        await writeFuseFile(backing, "/file", Uint8Array.of(0, 255, 2, 3, 4, 5, 6));
        let reads = 0, releases = 0, charges = 0;
        const view = {
            ...backing,
            async read(...args: Parameters<FuseFileSystem["read"]>) {
                reads++;
                return backing.read(...args);
            },
            async release(...args: Parameters<FuseFileSystem["release"]>) {
                releases++;
                await backing.release(...args);
            },
        };
        if (!snapshot) delete view.openSnapshot;
        const scoped = scopeFuseFileSystem(view, () => {
            if (++charges > 7) throw new Error("filesystem operation limit");
        }, new AbortController().signal);
        const stream = readFuseFileStream(scoped, "/file", { chunkSize: 2, start: 1, endExclusive: 6 });
        try {
            assert.deepEqual((await stream.next()).value, Uint8Array.of(255, 2));
            assert.deepEqual((await stream.next()).value, Uint8Array.of(3, 4));
            await stream.return(undefined);
            assert.deepEqual([charges, reads, releases], [7, 2, 1]);
        }
        finally {
            await stream.return(undefined);
            await scoped.destroy();
            await backing.destroy();
        }
    });
for (const devices of [false, true])
    test(`cancellation during backend method lookup prevents dispatch: devices=${devices}`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const controller = new AbortController();
        const reason = new Error("cancelled during method lookup");
        let dispatched = false;
        const view = new Proxy(backing, { get(target, key) {
                if (key === "getattr") {
                    controller.abort(reason);
                    return async () => { dispatched = true; return backing.getattr(backing.root); };
                }
                return Reflect.get(target, key, target);
            } });
        const overlay = devices ? createDeviceFuseFileSystem(view) : view;
        const scoped = scopeFuseFileSystem(overlay, () => { }, controller.signal);
        try {
            await assert.rejects(scoped.getattr(scoped.root), error => error === reason);
            assert.equal(dispatched, false);
        }
        finally {
            await scoped.destroy();
            if (devices)
                await overlay.destroy();
            await backing.destroy();
        }
    });
test("inode scope rejects invalid pathname limits instead of weakening the backend limit", async () => {
    const host = await backend();
    for (const maximum of [NaN, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => scopeFuseFileSystem(host.fuse, () => { }, new AbortController().signal, { maxPathComponents: maximum }), RangeError);
    }
});
test("inode creation and publication reject invalid modes asynchronously", async () => {
    const host = await backend();
    const core = scopeFuseFileSystem(host.fuse, () => { }, new AbortController().signal, { creationMask: 0o022 });
    try {
        let creating!: Promise<unknown>, publishing!: Promise<unknown>;
        assert.doesNotThrow(() => { creating = core.create!(core.root, new TextEncoder().encode("new"), { flag: "wx", mode: -1 }); });
        await assert.rejects(creating, { code: "EINVAL" });
        assert.doesNotThrow(() => {
            publishing = core.publish!(core.root, new TextEncoder().encode("new"), { [Symbol.asyncIterator]() { throw new Error("must not consume refused publication"); } }, { expected: null, mode: -1 });
        });
        await assert.rejects(publishing, { code: "EINVAL" });
    }
    finally {
        await core.destroy();
    }
});
test("inode scopes accept a FUSE-only core and drain independent handles after cancellation", async () => {
    const host = await backend();
    const controller = new AbortController();
    let charges = 0;
    const core = scopeFuseFileSystem(host.fuse, () => { charges++; }, controller.signal);
    const entry = await core.lookup(core.root, new TextEncoder().encode("f"));
    const first = await core.open(entry.ino);
    const second = await core.open(entry.ino);
    await core.forget(entry.ino, 1);
    assert.deepEqual(await core.read(entry.ino, first, 0n, 1), Uint8Array.of(1));
    await core.release(entry.ino, first);
    assert.deepEqual(await core.read(entry.ino, second, 1n, 1), Uint8Array.of(2));
    assert.equal(charges, 5);
    controller.abort("cancelled");
    await core.destroy();
    assert.equal(host.calls.filter(call => call === "release").length, 2);
    assert.ok(!host.calls.includes("destroy"));
    assert.equal((await host.fuse.getattr(host.fuse.root)).type, "directory");
});
test("scoped anonymous files preserve explicit modes and budget admission", async () => {
    const memory = createMemoryFuseFileSystem();
    const backing = memory;
    let admissions = 0;
    const core = scopeFuseFileSystem(backing, () => {
        if (++admissions > 1)
            throw new Error("budget");
    }, new AbortController().signal, { creationMask: 0o027 });
    try {
        const file = await core.createAnonymous!(core.root, 0o666);
        assert.equal(file.attr.mode! & 0o777, 0o666);
        await assert.rejects(core.createAnonymous!(core.root, 0o600), /budget/);
        await core.release(file.ino, file.fh);
        await core.forget(file.ino, 1);
    }
    finally {
        await core.destroy();
        await backing.destroy();
    }
});
for (const permissions of [false, true, undefined])
    test(`creation masks respect native permissions=${permissions} without overriding explicit modes`, async () => {
        const memory = createMemoryFuseFileSystem();
        const backing = memory;
        const core = scopeFuseFileSystem({ ...backing,
            async getattr(...args) {
                const { permissions: ignored, ...attr } = await backing.getattr(...args);
                return permissions === undefined ? attr : { ...attr, permissions };
            },
        }, () => { }, new AbortController().signal, { creationMask: 0o077 });
        try {
            for (const mode of [undefined, 0o640, 0o755]) {
                const options = { flag: "wx" as const, ...(mode === undefined ? {} : { mode }) };
                const created = await core.create!(core.root, new TextEncoder().encode(`create-${mode}`), options);
                assert.equal(created.attr.mode! & 0o777, mode ?? (permissions === false ? 0o666 : 0o600));
                assert.deepEqual(options, { flag: "wx", ...(mode === undefined ? {} : { mode }) });
                await core.release(created.ino, created.fh);
                await core.forget(created.ino, 1);
                const published = await core.publish!(core.root, new TextEncoder().encode(`publish-${mode}`), (async function* () { yield Uint8Array.of(1); })(), { expected: null, ...(mode === undefined ? {} : { mode }) });
                assert.equal(published.attr.mode! & 0o777, mode ?? (permissions === false ? 0o666 : 0o600));
                await core.forget(published.ino, 1);
            }
        }
        finally {
            await core.destroy();
        }
    });
for (const operation of ["create", "publish"] as const)
    test(`scoped ${operation} inspects permissions without forwarding mutation guards`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const name = new TextEncoder().encode("dir");
        await mkdirFusePath(memory, "/dir");
        const core = scopeFuseFileSystem({ ...backing,
            async getattr(ino, fh, options) {
                assert.deepEqual(Object.keys(options ?? {}).sort(), ["pathLimits", "signal"]);
                return backing.getattr(ino, fh, options);
            },
        }, () => { }, new AbortController().signal, { creationMask: 0o077 });
        try {
            const parent = await core.lookup(core.root, name);
            const settings = { expected: null, ancestors: [{ parent: core.root, name, ino: parent.ino }], pathLimits: { maxPathComponents: 10 } };
            if (operation === "create") {
                const entry = await core.create!(parent.ino, new TextEncoder().encode("file"), { ...settings, flag: "wx" });
                await core.release(entry.ino, entry.fh);
            }
            else {
                await core.publish!(parent.ino, new TextEncoder().encode("file"), (async function* () { yield Uint8Array.of(1); })(), settings);
            }
            assert.equal((await statFusePath(memory, "/dir/file")).mode! & 0o777, 0o600);
        }
        finally {
            await core.destroy();
            await backing.destroy();
        }
    });
async function backend() {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f", Uint8Array.of(1, 2, 3));
    await symlinkFusePath(fs, "f", "/link");
    const backing = fs;
    onTestFinished(() => backing.destroy());
    const { ino } = await backing.lookup(backing.root, new TextEncoder().encode("f"));
    const calls: string[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const fuse: FuseFileSystem = {
        ...backing,
        async destroy() { calls.push("destroy"); await backing.destroy(); },
        async lookup(...args) { calls.push("lookup"); signals.push(args[2]?.signal); return backing.lookup(...args); },
        async forget(...args) { calls.push("forget"); await backing.forget(...args); },
        async getattr(...args) { calls.push("getattr"); signals.push(args[2]?.signal); return backing.getattr(...args); },
        async access(...args) { calls.push("access"); signals.push(args[2]?.signal); await backing.access(...args); },
        async open(...args) { calls.push("open"); signals.push(args[1]?.signal); return backing.open(...args); },
        async read(...args) { calls.push("read"); signals.push(args[4]?.signal); return backing.read(...args); },
        async release(...args) { calls.push("release"); await backing.release(...args); },
        async readlink(...args) { calls.push("readlink"); signals.push(args[1]?.signal); return backing.readlink(...args); },
        async opendir(...args) { calls.push("opendir"); signals.push(args[1]?.signal); return backing.opendir(...args); },
        async readdir(...args) { calls.push("readdir"); signals.push(args[4]?.signal); return backing.readdir(...args); },
        async releasedir(...args) { calls.push("releasedir"); await backing.releasedir(...args); },
    };
    return { fs: fuse, fuse, ino, calls, signals };
}
test("scoped FUSE operations charge admission and retain cleanup after cancellation", async () => {
    const host = await backend();
    const controller = new AbortController();
    let charges = 0;
    const fs = scopeFuseFileSystem(host.fs, () => { charges++; }, controller.signal);
    assert.notEqual(fs, host);
    const core = fs;
    const entry = await core.lookup(core.root, new Uint8Array([102]));
    await core.getattr(entry.ino);
    await core.access(entry.ino, 4);
    const fh = await core.open(entry.ino);
    assert.deepEqual(await core.read(entry.ino, fh, 0n, 3), new Uint8Array([1, 2, 3]));
    const link = await core.lookup(core.root, new TextEncoder().encode("link"));
    assert.deepEqual(await core.readlink(link.ino), new TextEncoder().encode("f"));
    const dh = await core.opendir(core.root);
    assert.deepEqual((await core.readdir(core.root, dh, 0n, 10)).entries.map(item => new TextDecoder().decode(item.name)).sort(), ["f", "link"]);
    assert.equal(charges, 9);
    assert.ok(host.signals.every(signal => signal === controller.signal));
    controller.abort(false);
    await assert.rejects(core.read(entry.ino, fh, 0n, 3), reason => reason === false);
    await core.release(entry.ino, fh);
    await core.forget(entry.ino, 1);
    await core.forget(link.ino, 1);
    await core.releasedir(core.root, dh);
    assert.equal(charges, 9);
    assert.deepEqual(host.calls, ["lookup", "getattr", "access", "open", "read", "lookup", "readlink", "opendir", "readdir", "release", "forget", "forget", "releasedir"]);
});
test("scoped FUSE budget refusal precedes backend effects", async () => {
    const host = await backend();
    const failure = new Error("operation limit");
    const fs = scopeFuseFileSystem(host.fs, () => { throw failure; }, new AbortController().signal);
    await assert.rejects(fs.lookup(host.fuse.root, new Uint8Array([102])), reason => reason === failure);
    await assert.rejects(fs.open(host.ino), reason => reason === failure);
    assert.deepEqual(host.calls, []);
});
for (const operation of ["lookup", "open"] as const) {
    test(`scoped FUSE cancellation after ${operation} acquisition releases its result`, async () => {
        const host = await backend();
        const controller = new AbortController();
        const core = scopeFuseFileSystem(host.fs, () => { }, controller.signal);
        if (operation === "open") {
            await core.lookup(core.root, new Uint8Array([102]));
            host.calls.length = 0;
        }
        const original = host.fuse[operation];
        Object.assign(host.fuse, {
            [operation]: async (...args: never[]) => {
                const value = await Reflect.apply(original, host.fuse, args);
                controller.abort(0);
                return value;
            },
        });
        const pending = operation === "lookup"
            ? core.lookup(core.root, new Uint8Array([102]))
            : core.open(host.ino);
        await assert.rejects(pending, reason => reason === 0);
        assert.deepEqual(host.calls, [operation, operation === "lookup" ? "forget" : "release"]);
    });
}
test("scoped FUSE combines caller cancellation and refuses bytes arriving after abort", async () => {
    const host = await backend();
    const scope = new AbortController();
    const caller = new AbortController();
    const core = scopeFuseFileSystem(host.fs, () => { }, scope.signal);
    await core.lookup(core.root, new Uint8Array([102]));
    const fh = await core.open(host.ino);
    host.signals.length = 0;
    const original = host.fuse.read;
    host.fuse.read = async (...args) => {
        const result = await original(...args);
        caller.abort(null);
        return result;
    };
    await assert.rejects(core.read(host.ino, fh, 0n, 3, { signal: caller.signal }), reason => reason === null);
    assert.equal(host.signals[0]?.aborted, true);
    assert.equal(host.signals[0]?.reason, null);
});
test("replacement scopes retire old authority and use independent budgets and cancellation", async () => {
    const host = await backend();
    const previous = new AbortController();
    const current = new AbortController();
    let before = 0;
    let after = 0;
    const fs = scopeFuseFileSystem(host.fs, () => { before++; }, previous.signal);
    const core = fs;
    await core.getattr(core.root);
    await core.destroy();
    previous.abort();
    await assert.rejects(core.getattr(core.root), { code: "EBADF" });
    const next = scopeFuseFileSystem(host.fs, () => { after++; }, current.signal);
    assert.notEqual(next, core);
    await next.getattr(next.root);
    current.abort("done");
    await assert.rejects(next.getattr(next.root), reason => reason === "done");
    assert.equal(before, 1);
    assert.equal(after, 1);
    assert.deepEqual(host.signals, [previous.signal, current.signal]);
});
test("replacement scopes intersect their limits with backend bounds", async () => {
    const host = await backend();
    Object.assign(host.fuse, { pathLimits: { maxPathBytes: 30, maxPathComponents: 5 } });
    const signal = new AbortController().signal;
    const fs = scopeFuseFileSystem(host.fs, () => { }, signal, { maxPathComponents: 3 });
    const core = fs;
    assert.deepEqual(core.pathLimits, { maxPathBytes: 30, maxPathComponents: 3 });
    await fs.destroy();
    const next = scopeFuseFileSystem(host.fs, () => { }, signal, { maxPathComponents: 8 });
    assert.deepEqual(next.pathLimits, { maxPathBytes: 30, maxPathComponents: 5 });
    await next.destroy();
});
test("scoped FUSE cancellation during budget admission precedes backend effects", async () => {
    const host = await backend();
    const controller = new AbortController();
    const core = scopeFuseFileSystem(host.fs, () => { controller.abort(false); }, controller.signal);
    await assert.rejects(core.open(host.ino), reason => reason === false);
    assert.deepEqual(host.calls, []);
});
test("native pathname reads preserve an explicitly supplied scope traversal limit", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/a");
    await writeFuseFile(memory, "/a/file", new Uint8Array([1]));
    let charges = 0;
    const fs = scopeFuseFileSystem(memory, () => { charges++; }, new AbortController().signal, { maxPathComponents: 1 });
    await assert.rejects(readFuseFile(fs, "/a/file"), { code: "ENAMETOOLONG" });
    assert.equal(charges, 0);
});
test("one scoped FUSE view cannot forget another view's lookup references", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new Uint8Array([1]));
    const a = scopeFuseFileSystem(memory, () => { }, new AbortController().signal);
    const b = scopeFuseFileSystem(memory, () => { }, new AbortController().signal);
    const first = await a.lookup(a.root, new TextEncoder().encode("file"));
    const second = await b.lookup(b.root, new TextEncoder().encode("file"));
    assert.equal(first.ino, second.ino);
    await assert.rejects(a.forget(first.ino, 2), { code: "EINVAL" });
    assert.equal((await b.getattr(second.ino)).size, 1n);
    await a.forget(first.ino, 1);
    await assert.rejects(a.getattr(first.ino), { code: "EBADF" });
    assert.equal((await b.getattr(second.ino)).size, 1n);
    await b.forget(second.ino, 1);
});
test("scoped FUSE reserves lookup cleanup before concurrent forget calls", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new Uint8Array([1]));
    const a = scopeFuseFileSystem(memory, () => { }, new AbortController().signal);
    const b = scopeFuseFileSystem(memory, () => { }, new AbortController().signal);
    const first = await a.lookup(a.root, new TextEncoder().encode("file"));
    const second = await b.lookup(b.root, new TextEncoder().encode("file"));
    const results = await Promise.allSettled([a.forget(first.ino, 1), a.forget(first.ino, 1)]);
    assert.deepEqual(results.map(result => result.status), ["fulfilled", "rejected"]);
    assert.equal((await b.getattr(second.ino)).size, 1n);
    await b.forget(second.ino, 1);
});
test("scoped FUSE handles remain owned by the view that opened them", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new Uint8Array([1]));
    const a = scopeFuseFileSystem(memory, () => { }, new AbortController().signal);
    const b = scopeFuseFileSystem(memory, () => { }, new AbortController().signal);
    const first = await a.lookup(a.root, new TextEncoder().encode("file"));
    const second = await b.lookup(b.root, new TextEncoder().encode("file"));
    const fh = await b.open(second.ino);
    await b.forget(second.ino, 1);
    await assert.rejects(a.read(first.ino, fh, 0n, 1), { code: "EBADF" });
    await assert.rejects(a.getattr(first.ino, fh), { code: "EBADF" });
    await assert.rejects(a.release(first.ino, fh), { code: "EBADF" });
    assert.deepEqual(await b.read(second.ino, fh, 0n, 1), new Uint8Array([1]));
    assert.equal((await b.getattr(second.ino)).size, 1n);
    await a.forget(first.ino, 1);
    await b.release(second.ino, fh);
});
test("scoped FUSE snapshots open options once before backend admission", async () => {
    const host = await backend();
    const core = scopeFuseFileSystem(host.fs, () => { }, new AbortController().signal);
    await core.lookup(core.root, new Uint8Array([102]));
    let reads = 0;
    const settings = {
        get access() {
            if (++reads !== 1)
                throw new Error("open options read twice");
            return "read" as const;
        },
    };
    const original = host.fuse.open;
    host.fuse.open = async (ino, options) => {
        assert.equal(options?.access, "read");
        return original(ino, options);
    };
    const fh = await core.open(host.ino, settings);
    assert.equal(reads, 1);
    await core.release(host.ino, fh);
    await core.forget(host.ino, 1);
});
test("scoped native destroy releases owned resources without destroying its backing", async () => {
    const host = await backend();
    const core = scopeFuseFileSystem(host.fs, () => { }, new AbortController().signal);
    const entry = await core.lookup(core.root, new Uint8Array([102]));
    const fh = await core.open(entry.ino);
    const closing = core.destroy();
    assert.equal(core.destroy(), closing);
    await assert.rejects(core.read(entry.ino, fh, 0n, 3), { code: "EBADF" });
    await closing;
    assert.deepEqual(host.calls, ["lookup", "open", "release", "forget"]);
    await assert.rejects(core.release(entry.ino, fh), { code: "EBADF" });
    await assert.rejects(core.forget(entry.ino, 1), { code: "EBADF" });
});
test("scoped native destroy drains an admitted lookup and cleans its late acquisition", async () => {
    const host = await backend();
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const lookup = host.fuse.lookup;
    host.fuse.lookup = async (...args) => { enter(); await gate; return lookup(...args); };
    const core = scopeFuseFileSystem(host.fs, () => { }, new AbortController().signal);
    const pending = core.lookup(core.root, new Uint8Array([102]));
    await entered;
    let closed = false;
    const closing = core.destroy().then(() => { closed = true; });
    await Promise.resolve();
    assert.equal(closed, false);
    resume();
    await assert.rejects(pending, { code: "EBADF" });
    await closing;
    assert.deepEqual(host.calls, ["lookup", "forget"]);
});
test("scoped native destroy waits for admitted release and never replays ambiguous cleanup", async () => {
    const host = await backend();
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const failure = new Error("lost cleanup response");
    host.fuse.release = async () => { host.calls.push("release"); enter(); await gate; throw failure; };
    const core = scopeFuseFileSystem(host.fs, () => { }, new AbortController().signal);
    const entry = await core.lookup(core.root, new Uint8Array([102]));
    const fh = await core.open(entry.ino);
    const pending = core.release(entry.ino, fh);
    await entered;
    await assert.rejects(core.release(entry.ino, fh), { code: "EBADF" });
    const closing = core.destroy();
    resume();
    await assert.rejects(pending, error => error === failure);
    await closing;
    assert.deepEqual(host.calls, ["lookup", "open", "release", "forget"]);
});
test("scoped native lookup snapshots its name before returning to the caller", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/a", Uint8Array.of(65));
    await writeFuseFile(memory, "/b", Uint8Array.of(66));
    const core = scopeFuseFileSystem(memory, () => { }, new AbortController().signal);
    const name = new TextEncoder().encode("a");
    const pending = core.lookup(core.root, name);
    name[0] = 98;
    const entry = await pending;
    const fh = await core.open(entry.ino);
    assert.deepEqual(await core.read(entry.ino, fh, 0n, 1), Uint8Array.of(65));
    await core.destroy();
});
test("scope destruction does not re-report cleanup failures already delivered to its caller", async () => {
    const host = await backend();
    const failure = new Error("reported forget failure");
    host.fuse.forget = async () => { host.calls.push("forget"); throw failure; };
    const core = scopeFuseFileSystem(host.fs, () => { }, new AbortController().signal);
    const entry = await core.lookup(core.root, new Uint8Array([102]));
    await assert.rejects(core.forget(entry.ino, 1), error => error === failure);
    await core.destroy();
    assert.deepEqual(host.calls, ["lookup", "forget"]);
});
test("scope destruction attempts all cleanup and reports only the first failure", async () => {
    const host = await backend();
    const first = new Error("release failed"), second = new Error("forget failed");
    host.fuse.release = async () => { host.calls.push("release"); throw first; };
    host.fuse.forget = async () => { host.calls.push("forget"); throw second; };
    const core = scopeFuseFileSystem(host.fs, () => { }, new AbortController().signal);
    const entry = await core.lookup(core.root, new Uint8Array([102]));
    await core.open(entry.ino);
    await assert.rejects(core.destroy(), error => error === first);
    assert.deepEqual(host.calls, ["lookup", "open", "release", "forget"]);
});
for (const operation of ["lookup", "open"] as const) {
    test(`scope destruction reports failed internal ${operation} retirement without replacing cancellation or replaying`, async () => {
        const host = await backend();
        const controller = new AbortController();
        const core = scopeFuseFileSystem(host.fs, () => { }, controller.signal);
        if (operation === "open")
            await core.lookup(core.root, new Uint8Array([102]));
        const failure = new Error("internal retirement failed");
        const cleanup = operation === "lookup" ? "forget" : "release";
        host.fuse[cleanup] = async () => { host.calls.push(cleanup); throw failure; };
        const original = host.fuse[operation];
        Object.assign(host.fuse, {
            [operation]: async (...args: never[]) => {
                const value = await Reflect.apply(original, host.fuse, args);
                controller.abort(false);
                return value;
            },
        });
        const pending = operation === "lookup"
            ? core.lookup(core.root, new Uint8Array([102]))
            : core.open(host.ino);
        await assert.rejects(pending, reason => reason === false);
        const closing = core.destroy();
        await assert.rejects(closing, reason => reason === failure);
        assert.equal(core.destroy(), closing);
        assert.equal(host.calls.filter(call => call === cleanup).length, 1);
    });
}
for (const earlyRestore of [false, true])
    test(`scoped mkdir owns mode restoration after cancellation: explicit=${earlyRestore}`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const controller = new AbortController();
        const events: string[] = [];
        const mkdir = backing.mkdir!, forget = backing.forget;
        backing.mkdir = async (...args) => {
            assert.equal(args[3]?.restoreMode, 0o500);
            const entry = await mkdir(...args);
            return { ...entry, modeRestore: { async restore() { events.push("restore"); } } };
        };
        backing.forget = async (...args) => { events.push("forget"); await forget(...args); };
        const core = scopeFuseFileSystem(backing, () => { }, controller.signal);
        try {
            const entry = await core.mkdir!(core.root, new TextEncoder().encode("dir"), 0o700, { restoreMode: 0o500 });
            controller.abort("cancelled");
            await assert.rejects(core.setattr!(entry.ino, { mode: 0o777 }), reason => reason === "cancelled");
            if (earlyRestore) {
                await entry.modeRestore!.restore();
                await entry.modeRestore!.restore();
            }
            await core.destroy();
            assert.deepEqual(events, ["restore", "forget"]);
        }
        finally {
            await core.destroy();
            await backing.destroy();
        }
    });
test("scoped destroy restores a late mkdir before forgetting its receipt", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    const events: string[] = [];
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const mkdir = backing.mkdir!, forget = backing.forget;
    backing.mkdir = async (...args) => {
        const entry = await mkdir(...args);
        enter();
        await gate;
        return { ...entry, modeRestore: { async restore() { events.push("restore"); throw false; } } };
    };
    backing.forget = async (...args) => { events.push("forget"); await forget(...args); };
    const core = scopeFuseFileSystem(backing, () => { }, new AbortController().signal);
    const pending = core.mkdir!(core.root, new TextEncoder().encode("dir"), 0o700, { restoreMode: 0o500 });
    await entered;
    const closing = core.destroy();
    resume();
    await assert.rejects(pending, { code: "EBADF" });
    await assert.rejects(closing, reason => reason === false);
    assert.deepEqual(events, ["restore", "forget"]);
    await backing.destroy();
});
test("scoped mode restoration cannot acquire mutation authority outside writable roots", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    const allowed = await backing.mkdir!(backing.root, new TextEncoder().encode("allowed"), 0o700);
    const core = scopeFuseFileSystem(backing, () => { }, new AbortController().signal, { writableRoots: [{ ino: allowed.ino, ancestors: [] }] });
    try {
        await assert.rejects(core.mkdir!(core.root, new TextEncoder().encode("outside"), 0o700, { restoreMode: 0o500 }), { code: "EACCES" });
        await assert.rejects(backing.lookup(backing.root, new TextEncoder().encode("outside")), { code: "ENOENT" });
    }
    finally {
        await core.destroy();
        await backing.forget(allowed.ino, 1);
        await backing.destroy();
    }
});
test("scoped destroy waits for an in-flight mode restoration without replaying a failed lease", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    let restorations = 0;
    const mkdir = backing.mkdir!;
    backing.mkdir = async (...args) => ({ ...await mkdir(...args), modeRestore: { async restore() {
                restorations++;
                await gate;
                throw false;
            } } });
    const core = scopeFuseFileSystem(backing, () => { }, new AbortController().signal);
    const entry = await core.mkdir!(core.root, new TextEncoder().encode("dir"), 0o700, { restoreMode: 0o500 });
    const restoring = entry.modeRestore!.restore();
    assert.equal(entry.modeRestore!.restore(), restoring);
    let closed = false;
    const closing = core.destroy().finally(() => { closed = true; });
    await Promise.resolve();
    assert.equal(closed, false);
    resume();
    await assert.rejects(restoring, reason => reason === false);
    await assert.rejects(closing, reason => reason === false);
    assert.equal(restorations, 1);
    await backing.destroy();
});
for (const atomic of [false, true])
    test(`writable scope removal admission reflects added namespace guards: atomic=${atomic}`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const name = new TextEncoder().encode("allowed");
        const allowed = await backing.mkdir!(backing.root, name, 0o700);
        const core = scopeFuseFileSystem(atomic ? backing : { ...backing }, () => { }, new AbortController().signal, { writableRoots: [{ ino: allowed.ino, ancestors: [{ parent: backing.root, name, ino: allowed.ino }] }] });
        try {
            assert.equal((await core.getattr(core.root)).conditionalRemoval, false);
            assert.equal((await core.getattr(allowed.ino)).conditionalRemoval, atomic);
            const entry = await core.lookup(core.root, name);
            assert.equal(entry.attr.conditionalRemoval, atomic);
        }
        finally {
            await core.destroy();
            await backing.forget(allowed.ino, 1);
            await backing.destroy();
        }
    });

test("directory sync pins the admitted directory through scoped and device handle retirement", async () => {
    const memory = createMemoryFuseFileSystem();
    let entered!: () => void, resume!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const waiting = new Promise<void>(resolve => { resume = resolve; });
    const backing: FuseFileSystem = { ...memory, async fsyncdir(ino, dh, dataOnly, controls) {
        assert.equal(ino, memory.root);
        assert.equal(dataOnly, true);
        entered();
        await waiting;
        await memory.fsyncdir!(ino, dh, dataOnly, controls);
    } };
    const devices = createDeviceFuseFileSystem(backing);
    const scoped = scopeFuseFileSystem(devices, () => {}, new AbortController().signal);
    try {
        const dh = await scoped.opendir(scoped.root);
        const syncing = scoped.fsyncdir!(scoped.root, dh, true);
        await started;
        const closing = scoped.releasedir(scoped.root, dh);
        await assert.rejects(scoped.fsyncdir!(scoped.root, dh, false), { code: "EBADF" });
        resume();
        await Promise.all([syncing, closing]);
    } finally { resume(); await scoped.destroy(); await devices.destroy(); await memory.destroy(); }
});
