import { setattrFusePath } from '../src/fs/fuse-path-mutations.js';
import { mkdirFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { FsError } from "../src/contracts/errors.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { accessFusePath, openFuseFile, readFuseFile, readFuseFileStream, readlinkFusePath, realpathFusePath, resolveFusePath, statFusePath } from "../src/fs/fuse-runtime.js";
test("empty known appends declare zero and unsized streams keep their written prefix", async () => {
    const memory = createMemoryFuseFileSystem({ maxFileBytes: 1 });
    const sizes: bigint[] = [];
    const fs = { ...memory, async access(...args: Parameters<typeof memory.access>) {
        const bytes = args[2]?.appendBytes;
        if (bytes !== undefined) sizes.push(bytes);
        await memory.access(...args);
    } };
    try {
        await writeFuseFile(fs, "/file", new Uint8Array(), { flag: "ax" });
        await assert.rejects(writeFuseFile(fs, "/file", Uint8Array.of(1, 2), { flag: "a" }), { code: "EFBIG" });
        assert.deepEqual(await readFuseFile(fs, "/file"), new Uint8Array());
        await assert.rejects(writeFuseFile(fs, "/file", (async function* () {
            yield Uint8Array.of(1);
            yield Uint8Array.of(2);
        })(), { flag: "a" }), { code: "EFBIG" });
        assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1));
        assert.deepEqual(sizes, [0n, 2n]);
    } finally { await memory.destroy(); }
});

test("canonical paths preserve symlink traversal and release lookup ownership", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/dir");
    await symlinkFusePath(fs, "dir", "/alias");
    const core = fs;
    let references = 0;
    const view = { ...core,
        async lookup(...args: Parameters<typeof core.lookup>) { const value = await core.lookup(...args); references++; return value; },
        async forget(...args: Parameters<typeof core.forget>) { references -= args[1]; await core.forget(...args); },
    };
    try {
        assert.equal(await realpathFusePath(view, "/alias/../alias"), "/dir");
        assert.equal(await readlinkFusePath(view, "/alias"), "dir");
        await assert.rejects(readlinkFusePath(view, "/dir"), { code: "EINVAL" });
        assert.equal(references, 0);
    }
    finally {
        await core.destroy();
    }
});
test("native metadata and access release their walks and preserve final symlink selection", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(1, 2));
    await symlinkFusePath(fs, "file", "/link");
    const backing = fs;
    let retained = 0;
    const core = { ...backing,
        async lookup(...args: Parameters<typeof backing.lookup>) { const entry = await backing.lookup(...args); retained++; return entry; },
        async forget(...args: Parameters<typeof backing.forget>) { retained -= args[1]; await backing.forget(...args); },
    };
    try {
        assert.equal((await statFusePath(core, "/link")).size, 2n);
        assert.equal((await statFusePath(core, "/link", { followFinal: false })).type, "symlink");
        await accessFusePath(core, "/link", 4);
        await setattrFusePath(fs, "/file", { mode: 0 });
        await assert.rejects(accessFusePath(core, "/link", 4), { code: "EACCES" });
        assert.equal(retained, 0);
    }
    finally {
        await core.destroy();
    }
});
test("sequential descriptor streams ignore regular-file size metadata and require bounded collection", async () => {
    const memory = createMemoryFuseFileSystem();
    const core = createDeviceFuseFileSystem(memory, {
        keys: () => [3],
        get: () => ({ identity: {}, async getattr() { return { type: "file", size: 100n, mode: 0o100600 }; },
            async access() { }, async open() {
                let position = 0n;
                return {
                    async fileInfo() { return { seekable: false }; },
                    async read(offset, size) {
                        assert.equal(offset, position);
                        const length = Math.min(size, Number(2n - position));
                        position += BigInt(length);
                        return new Uint8Array(length).fill(65);
                    },
                    async release() { },
                };
            },
        }),
    });
    try {
        assert.deepEqual(await readFuseFile(core, "/dev/fd/3", { maxBytes: 2 }), Uint8Array.of(65, 65));
        await assert.rejects(readFuseFile(core, "/dev/fd/3"), { code: "EFBIG" });
        await assert.rejects(readFuseFileStream(core, "/dev/fd/3", { start: 1 }).next(), { code: "ESPIPE" });
    }
    finally {
        await core.destroy();
        await memory.destroy();
    }
});
test("native opens retain independent read and readwrite handles without truncation", async () => {
    const core = await fixture();
    const reader = await openFuseFile(core, "/file", { flag: "r" });
    const writer = await openFuseFile(core, "/file", { flag: "r", access: "readwrite" });
    try {
        await core.rename!(core.root, new TextEncoder().encode("file"), core.root, new TextEncoder().encode("moved"));
        assert.equal(await core.write!(writer.ino, writer.fh, 2n, new TextEncoder().encode("!")), 1);
        assert.equal(new TextDecoder().decode(await core.read(reader.ino, reader.fh, 0n, 6)), "ab!def");
        await assert.rejects(core.write!(reader.ino, reader.fh, 0n, Uint8Array.of(1)), { code: "EBADF" });
        await assert.rejects(openFuseFile(core, "/missing", { flag: "r" }), { code: "ENOENT" });
    }
    finally {
        await reader.release();
        await writer.release();
        await core.destroy();
    }
});
test("native reads treat unsupported descriptor information as unknown", async () => {
    const core = await fixture();
    const view = { ...core, async fileInfo() { throw new FsError("ENOTSUP"); } };
    try {
        assert.equal(new TextDecoder().decode(await readFuseFile(view, "/file", { maxBytes: 6 })), "abcdef");
        await assert.rejects(readFuseFile(view, "/file"), { code: "EFBIG" });
        await assert.rejects(readFuseFileStream(view, "/file", { start: 1 }).next(), { code: "ESPIPE" });
    }
    finally {
        await core.destroy();
    }
});
test("exclusive native opens transfer cleanup beyond handle release", async () => {
    const fs = createMemoryFuseFileSystem(), core = fs;
    const created = await openFuseFile(core, "/owned", { flag: "wx", ownCleanup: true });
    assert.ok(created.cleanup);
    await core.write!(created.ino, created.fh, 0n, Uint8Array.of(7));
    await created.release();
    await created.cleanup.remove();
    await assert.rejects(statFusePath(fs, "/owned"), { code: "ENOENT" });
    await core.destroy();
});
test("cancelled native open removes an acquired cleanup lease before returning", async () => {
    for (const reason of [false, null, 0, ""]) {
        const fs = createMemoryFuseFileSystem(), core = fs, controller = new AbortController();
        let releases = 0;
        const view = { ...core,
            async create(...args: Parameters<NonNullable<typeof core.create>>) {
                const entry = await core.create!(...args);
                controller.abort(reason);
                return entry;
            },
            async release(...args: Parameters<typeof core.release>) { releases++; await core.release(...args); },
        };
        await assert.rejects(openFuseFile(view, "/owned", { flag: "wx", ownCleanup: true, signal: controller.signal }), error => error === reason);
        assert.equal(releases, 1);
        await assert.rejects(statFusePath(fs, "/owned"), { code: "ENOENT" });
        await core.destroy();
    }
});
test("nonexclusive native opens refuse cleanup acquisition before effects", async () => {
    const core = await fixture();
    for (const flag of ["r", "w", "a"] as const) {
        await assert.rejects(openFuseFile(core, "/file", { flag, ownCleanup: true }), { code: "EINVAL" });
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(core, "/file")), "abcdef");
    await core.destroy();
});
test("native reads preserve descriptor information failures and falsey cancellation", async () => {
    const core = await fixture();
    let releases = 0;
    const view = { ...core,
        async release(...args: Parameters<typeof core.release>) { releases++; await core.release(...args); },
    };
    try {
        const failure = new FsError("EIO");
        await assert.rejects(readFuseFile({ ...view, async fileInfo() { throw failure; } }, "/file", { maxBytes: 6 }), error => error === failure);
        for (const reason of [null, false, 0, ""]) {
            const controller = new AbortController();
            await assert.rejects(readFuseFile({ ...view, async fileInfo() {
                    controller.abort(reason);
                    throw new FsError("ENOTSUP");
                } }, "/file", { maxBytes: 6, signal: controller.signal }), error => error === reason);
        }
        assert.equal(releases, 5);
    }
    finally {
        await core.destroy();
    }
});
test("native no-follow opens reject final symlinks before truncation", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(1));
    await symlinkFusePath(fs, "file", "/link");
    const core = fs;
    try {
        await assert.rejects(openFuseFile(core, "/link", { noFollow: true, flag: "w" }), { code: "ELOOP" });
        assert.deepEqual(await readFuseFile(core, "/file"), Uint8Array.of(1));
    }
    finally {
        await core.destroy();
    }
});
test("an explicit retained root rejects parent traversal beyond its boundary", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/jail");
    await mkdirFusePath(memory, "/jail/child");
    await symlinkFusePath(memory, "../outside", "/jail/link");
    const core = memory;
    const jail = await resolveFusePath(core, "/jail");
    try {
        for (const path of ["..", "../outside", "child/../..", "link"]) {
            await assert.rejects(resolveFusePath(core, path, { root: jail.ino }), { code: "EACCES" });
        }
        const implicit = await resolveFusePath(core, "/..");
        assert.equal(implicit.ino, core.root);
        await implicit.forget();
    }
    finally {
        await jail.forget();
        await core.destroy();
    }
});
async function fixture() {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new TextEncoder().encode("abcdef"));
    return fs;
}
test("native stream snapshots its range when created", async () => {
    const core = await fixture();
    const options = { start: 0, endExclusive: 2 };
    const stream = readFuseFileStream(core, "/file", options);
    options.start = 4;
    options.endExclusive = 6;
    try {
        assert.equal(new TextDecoder().decode((await stream.next()).value), "ab");
    }
    finally {
        await stream.return(undefined);
    }
});
test("native stream does not forward mutable caller controls to the backend", async () => {
    const core = await fixture();
    const options = { signal: new AbortController().signal, chunkSize: 2 };
    const stream = readFuseFileStream(core, "/file", options);
    assert.equal(new TextDecoder().decode((await stream.next()).value), "ab");
    options.signal = AbortSignal.abort(new Error("mutated caller signal"));
    try {
        assert.equal(new TextDecoder().decode((await stream.next()).value), "cd");
    }
    finally {
        await stream.return(undefined);
    }
});
test("whole-file reads ignore undeclared stream ranges", async () => {
    const core = await fixture();
    const value = await Reflect.apply(readFuseFile, undefined, [core, "/file", { start: 4, endExclusive: 6 }]);
    assert.equal(new TextDecoder().decode(value), "abcdef");
});
test("native path validation reports EINVAL for invalid path values", async () => {
    const core = await fixture();
    for (const value of [42, null, undefined, {}, new Uint8Array([102])]) {
        await assert.rejects(Reflect.apply(resolveFusePath, undefined, [core, value]), { code: "EINVAL" });
    }
});


test("finite nonseekable files collect to EOF while preserving read caps and positioned-read refusal", async () => {
  const raw = await fixture();
  const fs = { ...raw, async fileInfo() { return { seekable: false, wholeFile: true }; } };
  try {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "abcdef");
    await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 5 }), { code: "EFBIG" });
    await assert.rejects(readFuseFileStream(fs, "/file", { start: 1 }).next(), { code: "ESPIPE" });
  } finally { await raw.destroy(); }
});

test("inherited root options cannot replace the filesystem traversal root", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(42));
    const original = Object.getOwnPropertyDescriptor(Object.prototype, "root");
    try {
        Object.defineProperty(Object.prototype, "root", { value: "/foreign", configurable: true });
        assert.equal((await statFusePath(fs, "/file")).size, 1n);
        assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(42));
        const chunks = [];
        for await (const chunk of readFuseFileStream(fs, "/file")) chunks.push(chunk);
        assert.deepEqual(chunks, [Uint8Array.of(42)]);
        await writeFuseFile(fs, "/updated", Uint8Array.of(43));
        assert.deepEqual(await readFuseFile(fs, "/updated"), Uint8Array.of(43));
    } finally {
        if (original) Object.defineProperty(Object.prototype, "root", original);
        else Reflect.deleteProperty(Object.prototype, "root");
        await fs.destroy();
    }
});
