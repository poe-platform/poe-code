import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { symlinkFusePath, renameFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath, readFuseFile } from "../src/fs/fuse-runtime.js";
import type { FuseFileSystem, FuseInode, ResolvedFusePath } from "../src/contracts/fuse.js";
import { BytePath } from "../src/contracts/object.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const code = (value: string) => (error: unknown) => (error as {
    code?: string;
})?.code === value;
const canonical = (entry: ResolvedFusePath) => text(entry.canonicalPath.bytes());
async function fixture() {
    const memory = createMemoryFuseFileSystem();
    for (const path of ["/mnt", "/mnt/sub", "/mnt/sub/deep", "/mnt/nested", "/other"])
        await mkdirFusePath(memory, path);
    await writeFuseFile(memory, "/outside", bytes("global"));
    await writeFuseFile(memory, "/mnt/file", bytes("mount"));
    await writeFuseFile(memory, "/mnt/sub/file", bytes("grant"));
    await writeFuseFile(memory, "/mnt/nested/file", bytes("nested"));
    const raw = memory;
    const mounted = await raw.lookup(raw.root, bytes("mnt"));
    const nested = await raw.lookup(mounted.ino, bytes("nested"));
    const roots = new Set([raw.root, mounted.ino, nested.ino]);
    const domains = new Map<FuseInode, FuseInode>([...roots].map(root => [root, root]));
    const calls = { lookup: 0, forget: 0 };
    const core: FuseFileSystem = { ...raw,
        async lookup(parent, name, options) {
            const entry = await raw.lookup(parent, name, options);
            calls.lookup++;
            const boundary = roots.has(entry.ino) ? entry.ino : domains.get(parent)!;
            domains.set(entry.ino, boundary);
            return { ...entry, boundary };
        },
        async forget(ino, count) { calls.forget += count; await raw.forget(ino, count); },
    };
    return { memory, raw, core, mounted, calls };
}
test("absolute backend symlink resets at originating mount and yields observed canonical path", async () => {
    const { memory, raw, core } = await fixture();
    try {
        await symlinkFusePath(memory, "/file", "/mnt/absolute");
        assert.equal(text(await readFuseFile(core, "/mnt/absolute")), "mount");
        const entry = await resolveFusePath(core, "/mnt/absolute");
        assert.equal(canonical(entry), "/mnt/file");
        await entry.forget();
    }
    finally {
        await raw.destroy();
    }
});
test("explicit dotdot leaves a mount but dotdot reached through a symlink cannot", async () => {
    const { memory, raw, core, calls } = await fixture();
    try {
        assert.equal(text(await readFuseFile(core, "/mnt/../outside")), "global");
        await symlinkFusePath(memory, "..", "/mnt/up");
        await assert.rejects(readFuseFile(core, "/mnt/up/outside"), code("EACCES"));
        await symlinkFusePath(memory, "/../outside", "/mnt/absolute-up");
        await assert.rejects(readFuseFile(core, "/mnt/absolute-up"), code("EACCES"));
        assert.equal(calls.lookup, calls.forget);
    }
    finally {
        await raw.destroy();
    }
});
test("ordinary nested mount traversal is allowed but a symlink locks its original suffix", async () => {
    const { memory, raw, core, calls } = await fixture();
    try {
        assert.equal(text(await readFuseFile(core, "/mnt/nested/file")), "nested");
        await symlinkFusePath(memory, ".", "/mnt/here");
        await assert.rejects(readFuseFile(core, "/mnt/here/nested/file"), code("EACCES"));
        await symlinkFusePath(memory, "nested/file", "/mnt/cross");
        await assert.rejects(readFuseFile(core, "/mnt/cross"), code("EACCES"));
        assert.equal(calls.lookup, calls.forget);
    }
    finally {
        await raw.destroy();
    }
});
test("symlink expansion precedes original dotdot and nested links keep the first domain", async () => {
    const { memory, raw, core } = await fixture();
    try {
        await symlinkFusePath(memory, "sub/deep", "/mnt/link");
        assert.equal(text(await readFuseFile(core, "/mnt/link/../file")), "grant");
        const entry = await resolveFusePath(core, "/mnt/link/../file");
        assert.equal(canonical(entry), "/mnt/sub/file");
        await entry.forget();
        await symlinkFusePath(memory, "/file", "/mnt/absolute");
        await symlinkFusePath(memory, "absolute", "/mnt/chain");
        assert.equal(text(await readFuseFile(core, "/mnt/chain")), "mount");
    }
    finally {
        await raw.destroy();
    }
});
test("a narrower root rebases absolute links and explicit grants reject upward escape", async () => {
    const { memory, raw, core, mounted } = await fixture();
    const held = await core.lookup(mounted.ino, bytes("sub"));
    try {
        await symlinkFusePath(memory, "/file", "/mnt/sub/absolute");
        await symlinkFusePath(memory, "../file", "/mnt/sub/up");
        for (const scoped of [false, true]) {
            const view = scoped ? { ...core, root: held.ino } : core;
            for (const path of ["/absolute", "/up", "/deep/../file"]) {
                if (!scoped && path === "/up") {
                    await assert.rejects(resolveFusePath(view, path, { root: held.ino }), code("EACCES"));
                    continue;
                }
                const entry = await resolveFusePath(view, path, scoped ? {} : { root: held.ino });
                assert.equal(canonical(entry), "/file");
                const fh = await view.open(entry.ino);
                assert.equal(text(await view.read(entry.ino, fh, 0n, 100)), "grant");
                await view.release(entry.ino, fh);
                await entry.forget();
            }
        }
    }
    finally {
        await core.forget(held.ino, 1);
        await raw.destroy();
    }
});
test("a held mount root retains the mount escape rejection", async () => {
    const { memory, raw, core, mounted } = await fixture();
    try {
        await symlinkFusePath(memory, "../outside", "/mnt/up");
        await assert.rejects(resolveFusePath(core, "/up", { root: mounted.ino }), code("EACCES"));
    }
    finally {
        await raw.destroy();
    }
});
test("non-followed final symlink has no traversal boundary lock", async () => {
    const { memory, raw, core } = await fixture();
    try {
        await symlinkFusePath(memory, "../outside", "/mnt/up");
        const entry = await resolveFusePath(core, "/mnt/up", { followFinal: false });
        assert.equal(entry.attr.type, "symlink");
        assert.equal(canonical(entry), "/mnt/up");
        await entry.forget();
    }
    finally {
        await raw.destroy();
    }
});
test("retained rename preserves authority while canonical spelling remains the observed lookup walk", async () => {
    const { memory, raw, core } = await fixture();
    await symlinkFusePath(memory, "sub/file", "/mnt/link");
    const observed = core.lookup;
    let renamed = false;
    core.lookup = async (...args) => {
        const entry = await observed(...args);
        if (!renamed && text(args[1]) === "mnt") {
            renamed = true;
            await renameFusePath(memory, "/mnt", "/renamed");
        }
        return entry;
    };
    try {
        const entry = await resolveFusePath(core, "/mnt/link");
        assert.equal(canonical(entry), "/mnt/sub/file");
        const fh = await core.open(entry.ino);
        assert.equal(text(await core.read(entry.ino, fh, 0n, 100)), "grant");
        await core.release(entry.ino, fh);
        await entry.forget();
    }
    finally {
        await raw.destroy();
    }
});
test("mismatched-domain lookup is retired and cleanup failure does not replace denial", async () => {
    const { memory, raw, core, calls } = await fixture();
    await symlinkFusePath(memory, ".", "/mnt/here");
    const forget = core.forget;
    core.forget = async (...args) => { await forget(...args); throw new Error("retirement failed after consumption"); };
    try {
        await assert.rejects(resolveFusePath(core, "/mnt/here/nested/file"), code("EACCES"));
        assert.equal(calls.lookup, calls.forget);
    }
    finally {
        await raw.destroy();
    }
});
test("canonical bytes are owned and lossless, with root represented by slash", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/opaque", bytes("data"));
    const raw = memory;
    const core: FuseFileSystem = { ...raw, lookup(parent, name, options) {
            assert.deepEqual(name, Uint8Array.of(255));
            return raw.lookup(parent, bytes("opaque"), options);
        } };
    try {
        const input = Uint8Array.of(47, 255), entry = await resolveFusePath(core, new BytePath(input));
        input[1] = 65;
        const observed = entry.canonicalPath;
        assert.deepEqual(observed.bytes(), Uint8Array.of(47, 255));
        const copy = observed.bytes();
        copy[1] = 66;
        assert.deepEqual(observed.bytes(), Uint8Array.of(47, 255));
        await entry.forget();
        const root = await resolveFusePath(core, "/");
        assert.equal(canonical(root), "/");
        await root.forget();
    }
    finally {
        await raw.destroy();
    }
});
