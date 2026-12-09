import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import * as currentRuntime from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import type { FuseDirectoryHandle, FuseFileSystem, FusePath } from "../src/contracts/fuse.js";
import type { ReadDirectoryOptions } from "../src/contracts/filesystem.js";
interface Entry {
    name: Uint8Array;
    type: "file" | "directory" | "symlink";
    nextOffset: bigint;
}
interface Page {
    entries: readonly Entry[];
    eof: boolean;
}
type DirectoryCore = FuseFileSystem;
const encode = (value: string) => new TextEncoder().encode(value);
const code = (expected: string) => (error: unknown) => (error as {
    code?: string;
})?.code === expected;
function runtime() {
    const candidate = currentRuntime as unknown as {
        iterateFuseDirectory(fs: DirectoryCore, path: FusePath, options?: ReadDirectoryOptions): AsyncGenerator<Entry>;
        readFuseDirectory(fs: DirectoryCore, path: FusePath, options?: ReadDirectoryOptions): Promise<readonly Entry[]>;
    };
    assert.equal(typeof candidate.iterateFuseDirectory, "function", "missing native directory stream");
    assert.equal(typeof candidate.readFuseDirectory, "function", "missing native directory collector");
    return candidate;
}
async function fixture(names = ["a", "b", "c"]) {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dir");
    const raw = memory, handle = {} as FuseDirectoryHandle;
    const calls = { opened: 0, released: 0, forgotten: 0, pages: [] as {
            offset: bigint;
            maximum: number;
        }[] };
    const entries = names.map((name, index): Entry => ({ name: encode(name), type: "file", nextOffset: BigInt(index + 1) }));
    const core: DirectoryCore = { ...raw,
        async opendir() { calls.opened++; return handle; },
        async readdir(_ino, dh, offset, maximum) {
            assert.equal(dh, handle);
            calls.pages.push({ offset, maximum });
            const start = Number(offset), page = entries.slice(start, start + maximum);
            return { entries: page, eof: start + page.length >= entries.length };
        },
        async releasedir(_ino, dh) { assert.equal(dh, handle); calls.released++; },
        async forget(...args) { calls.forgotten++; await raw.forget(...args); },
    };
    return { core, raw, calls, entries };
}
test("collector caps before its own growth and asks for at most the overflow probe", async () => {
    const api = runtime(), { core, raw, calls } = await fixture();
    try {
        await assert.rejects(api.readFuseDirectory(core, "/dir", { maxEntries: 2 }), code("EFBIG"));
        assert.ok(calls.pages.every(page => page.maximum <= 3));
        assert.equal(calls.released, 1);
        assert.equal(calls.forgotten, 1);
    }
    finally {
        await raw.destroy();
    }
});
for (const change of ["grow", "shrink"]) {
    test(`directory admission rejects a page whose entries ${change} while observing a name`, async () => {
        const { core, raw, calls, entries } = await fixture(["first"]);
        Object.defineProperty(entries[0], "name", { get() {
            if (change === "grow") entries.push({ name: encode("late"), type: "file", nextOffset: 2n });
            else entries.length = 0;
            return encode("first");
        } });
        core.readdir = async () => ({ entries, eof: true });
        try {
            await assert.rejects(runtime().readFuseDirectory(core, "/dir", { maxEntries: 1 }), { code: "EIO", syscall: "readdir" });
            assert.equal(calls.released, 1);
            assert.equal(calls.forgotten, 1);
        } finally { await raw.destroy(); }
    });
}
test("stream acquisition is lazy and early return retires exactly its handle and lookup", async () => {
    const api = runtime(), { core, raw, calls } = await fixture(Array.from({ length: 300 }, (_, i) => `${i}`));
    try {
        const stream = api.iterateFuseDirectory(core, "/dir");
        assert.equal(calls.opened, 0);
        assert.equal(new TextDecoder().decode((await stream.next()).value!.name), "0");
        assert.equal(calls.pages.length, 1);
        assert.ok(calls.pages[0]!.maximum < 300);
        await stream.return(undefined);
        assert.equal(calls.released, 1);
        assert.equal(calls.forgotten, 1);
    }
    finally {
        await raw.destroy();
    }
});
test("stream snapshots caller controls before acquisition", async () => {
    const api = runtime(), { core, raw, calls } = await fixture();
    try {
        const options = { maxEntries: 0, signal: new AbortController().signal };
        const stream = api.iterateFuseDirectory(core, "/dir", options);
        options.maxEntries = 100;
        options.signal = AbortSignal.abort(new Error("later mutation"));
        await assert.rejects(stream.next(), code("EFBIG"));
        assert.deepEqual(calls.pages.map(value => value.maximum), [1]);
        assert.equal(calls.released, 1);
        assert.equal(calls.forgotten, 1);
    }
    finally {
        await raw.destroy();
    }
});
test("abort after acquiring a directory still releases the acquired resource", async () => {
    const api = runtime(), { core, raw, calls } = await fixture();
    const controller = new AbortController(), reason = new Error("abort after open");
    const open = core.opendir;
    core.opendir = async (...args) => { const dh = await open(...args); controller.abort(reason); return dh; };
    try {
        await assert.rejects(api.readFuseDirectory(core, "/dir", { signal: controller.signal }), error => error === reason);
        assert.equal(calls.pages.length, 0);
        assert.equal(calls.released, 1);
        assert.equal(calls.forgotten, 1);
    }
    finally {
        await raw.destroy();
    }
});
test("primary enumeration failure survives release failure, with lookup cleanup attempted", async () => {
    const api = runtime(), { core, raw, calls } = await fixture();
    const primary = new Error("enumeration failed");
    core.readdir = async () => { throw primary; };
    core.releasedir = async () => { calls.released++; throw new Error("cleanup failed"); };
    try {
        await assert.rejects(api.readFuseDirectory(core, "/dir"), error => error === primary);
        assert.equal(calls.released, 1);
        assert.equal(calls.forgotten, 1);
    }
    finally {
        await raw.destroy();
    }
});
test("malformed or nonprogressing pages reject without hiding cleanup", async () => {
    const api = runtime();
    const invalid: Page[] = [
        { entries: [], eof: false },
        { entries: [{ name: encode("."), type: "file", nextOffset: 1n }], eof: true },
        { entries: [{ name: encode(".."), type: "file", nextOffset: 1n }], eof: true },
        { entries: [{ name: encode("a/b"), type: "file", nextOffset: 1n }], eof: true },
        { entries: [{ name: encode("a\0b"), type: "file", nextOffset: 1n }], eof: true },
        { entries: [{ name: new Uint8Array(), type: "file", nextOffset: 1n }], eof: true },
        { entries: [{ name: encode("a"), type: "file", nextOffset: 0n }], eof: false },
    ];
    for (const page of invalid) {
        const { core, raw, calls } = await fixture();
        core.readdir = async () => page;
        try {
            await assert.rejects(api.readFuseDirectory(core, "/dir"), code("EIO"));
            assert.equal(calls.released, 1);
            assert.equal(calls.forgotten, 1);
        }
        finally {
            await raw.destroy();
        }
    }
});
test("unsigned64 cookies need not be increasing", async () => {
    const api = runtime(), { core, raw, calls } = await fixture();
    core.readdir = async (_ino, _dh, offset, maximum) => {
        calls.pages.push({ offset, maximum });
        if (offset === 0n)
            return { entries: [{ name: encode("a"), type: "file", nextOffset: 0xffffffffffffffffn }], eof: false };
        assert.equal(offset, 0xffffffffffffffffn);
        return { entries: [{ name: encode("b"), type: "file", nextOffset: 1n }], eof: true };
    };
    try {
        const entries = await api.readFuseDirectory(core, "/dir");
        assert.equal(entries.length, 2);
        assert.deepEqual(calls.pages.map(page => page.offset), [0n, 0xffffffffffffffffn]);
    }
    finally {
        await raw.destroy();
    }
});
test("stream names remain owned after the backend reuses its next-page buffer", async () => {
    const api = runtime(), { core, raw } = await fixture();
    const scratch = Uint8Array.of(65);
    core.readdir = async (_ino, _dh, offset) => {
        scratch[0] = offset === 0n ? 65 : 66;
        return { entries: [{ name: scratch, type: "file", nextOffset: offset + 1n }], eof: offset !== 0n };
    };
    try {
        const stream = api.iterateFuseDirectory(core, "/dir");
        const first = (await stream.next()).value!;
        const second = (await stream.next()).value!;
        assert.deepEqual(first.name, Uint8Array.of(65));
        assert.deepEqual(second.name, Uint8Array.of(66));
        await stream.return(undefined);
    }
    finally {
        await raw.destroy();
    }
});
test("malformed entry records and out-of-domain cookies report EIO", async () => {
    const api = runtime();
    for (const entry of [null, undefined, 3, { name: encode("a"), type: "unknown", nextOffset: 1n },
        { name: encode("a"), type: "file", nextOffset: 0x10000000000000000n }, { name: encode("a"), type: "file", nextOffset: -1n }]) {
        const { core, raw, calls } = await fixture();
        core.readdir = async () => ({ entries: [entry], eof: true } as unknown as Page);
        try {
            await assert.rejects(api.readFuseDirectory(core, "/dir"), code("EIO"));
            assert.equal(calls.released, 1);
            assert.equal(calls.forgotten, 1);
        }
        finally {
            await raw.destroy();
        }
    }
});
test("cancelled page publication and early-return cleanup keep their primary errors", async () => {
    const api = runtime();
    for (const cancel of [true, false]) {
        const { core, raw, calls } = await fixture(), controller = new AbortController();
        const reason = new Error(cancel ? "page cancellation" : "close failure"), readdir = core.readdir;
        if (cancel)
            core.readdir = async (...args) => { const page = await readdir(...args); controller.abort(reason); return page; };
        core.releasedir = async () => { calls.released++; throw reason; };
        try {
            const stream = api.iterateFuseDirectory(core, "/dir", { signal: controller.signal });
            if (cancel)
                await assert.rejects(stream.next(), error => error === reason);
            else {
                await stream.next();
                await assert.rejects(stream.return(undefined), error => error === reason);
            }
            assert.equal(calls.released, 1);
            assert.equal(calls.forgotten, 1);
        }
        finally {
            await raw.destroy();
        }
    }
});
test("multi-cookie cycles fail with bounded iterator state and retire resources", async () => {
    const api = runtime();
    for (const cookies of [[1n, 2n], [9n, 8n, 1n, 2n, 3n]]) {
        const { core, raw, calls } = await fixture();
        let pages = 0;
        core.readdir = async (_ino, _dh, offset) => {
            if (++pages > 32)
                throw new Error("cycle was not detected");
            const current = cookies.indexOf(offset);
            const next = current < 0 ? cookies[0]! : cookies[current === cookies.length - 1 ? (cookies.length === 2 ? 0 : 2) : current + 1]!;
            return { entries: [{ name: encode("entry"), type: "file", nextOffset: next }], eof: false };
        };
        try {
            await assert.rejects(api.readFuseDirectory(core, "/dir"), code("EIO"));
            assert.ok(pages <= 16);
            assert.equal(calls.released, 1);
            assert.equal(calls.forgotten, 1);
        }
        finally {
            await raw.destroy();
        }
    }
});
test("a cycle inside one page is rejected before yielding its repeated continuation", async () => {
    const api = runtime(), { core, raw, calls } = await fixture();
    core.readdir = async () => ({
        entries: [1n, 2n, 1n].map(nextOffset => ({ name: encode("entry"), type: "file" as const, nextOffset })),
        eof: true,
    });
    try {
        await assert.rejects(api.readFuseDirectory(core, "/dir"), code("EIO"));
        assert.equal(calls.released, 1);
        assert.equal(calls.forgotten, 1);
    }
    finally {
        await raw.destroy();
    }
});
test("native directory iteration stays beneath a retained traversal root", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/owned");
    await writeFuseFile(memory, "/owned/inside", encode("in"));
    await writeFuseFile(memory, "/outside", encode("out"));
    const fs = memory, root = await currentRuntime.resolveFusePath(fs, "/owned");
    try {
        const entries = await currentRuntime.readFuseDirectory(fs, "/", { root: root.ino });
        assert.deepEqual(entries.map(entry => new TextDecoder().decode(entry.name)), ["inside"]);
        await assert.rejects(currentRuntime.readFuseDirectory(fs, "..", { root: root.ino }), code("EACCES"));
    }
    finally {
        await root.forget();
    }
});
