import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { rootFuseFileSystem } from "../src/fs/fuse-rooted.js";
import { mkdirFusePath, renameFusePath, linkFusePath, setattrFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, resolveFusePath, readlinkFusePath, resolveFusePublicationTarget } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test, expect, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { readFuseFile, openFuseFile, statFusePath, readFuseDirectory } from "../src/fs/fuse-runtime.js";
import { removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { FsError } from "../src/contracts/errors.js";
const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
test.each([true, false])("overlay rejects cyclic directory cookies when lower entries are hidden: %s", async (hidden) => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/shared", bytes("lower"));
    if (hidden) await writeFuseFile(upper, "/shared", bytes("upper"));
    let calls = 0;
    const fs = createOverlayFuseFileSystem({ upper, lower: { ...lower,
        async readdir(ino, dh, offset, maximum, options) {
            if (!maximum) return lower.readdir(ino, dh, offset, maximum, options);
            if (++calls > 16) throw new Error("directory did not stop on repeated cookies");
            return { entries: [{ name: bytes("shared"), type: "file", nextOffset: offset === 3n ? 1n : offset + 1n }], eof: false };
        }
    } });
    const dh = await fs.opendir(fs.root);
    try {
        await assert.rejects(async () => {
            let offset = 0n;
            for (;;) {
                const page = await fs.readdir(fs.root, dh, offset, 1);
                offset = page.entries.at(-1)?.nextOffset ?? offset;
                if (page.eof) return;
            }
        }, { code: "EIO" });
        assert.ok(calls <= 16);
    } finally { await fs.releasedir(fs.root, dh); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay refuses lower hardlink copy-up before creating upper ancestors", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/dir");
    await writeFuseFile(lower, "/dir/file", bytes("original"));
    await linkFusePath(lower, "/dir/file", "/alias");
    const fs = createOverlayFuseFileSystem({ upper, lower });
    try {
        await assert.rejects(writeFuseFile(fs, "/dir/file", bytes("changed")), { code: "ENOTSUP" });
        assert.equal(text(await readFuseFile(fs, "/dir/file")), "original");
        assert.equal(text(await readFuseFile(fs, "/alias")), "original");
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay supports ordinary creation over external lower storage without advertising atomic comparison", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/existing", bytes("original"));
    // A native external provider cannot participate in in-process atomic inspection.
    const fs = createOverlayFuseFileSystem({ lower: { ...lower }, upper });
    try {
        assert.equal((await fs.getattr(fs.root)).atomicPublication, false);
        await writeFuseFile(fs, "/created", bytes("new"));
        await writeFuseFile(fs, "/existing", bytes("changed"));
        assert.equal(text(await readFuseFile(fs, "/existing")), "changed");
        assert.equal(text(await readFuseFile(lower, "/existing")), "original");
        await assert.rejects(readFuseFile(lower, "/created"), { code: "ENOENT" });
        await assert.rejects(writeFuseFile(fs, "/created", bytes("collision"), { flag: "wx" }), { code: "EEXIST" });
        await assert.rejects(fs.create!(fs.root, bytes("guarded"), { flag: "wx", expected: null }), { code: "ENOTSUP" });
        await assert.rejects(readFuseFile(fs, "/guarded"), { code: "ENOENT" });
    } finally {
        await fs.destroy();
        await upper.destroy();
        await lower.destroy();
    }
});
for (const layer of ["upper", "lower"] as const)
    for (const readiness of ["absent", "ENOTSUP", "unknown", "blocked", "ready"] as const) {
        test(`overlay retains ${layer} ${readiness} read observation`, async () => {
            const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
            const selected = layer === "upper" ? upper : lower;
            await writeFuseFile(selected, "/file", bytes("data"));
            const backing = { ...selected };
            if (readiness === "absent")
                delete backing.probeRead;
            else
                backing.probeRead = async () => {
                    if (readiness === "ENOTSUP")
                        throw new FsError("ENOTSUP");
                    return readiness;
                };
            const fs = createOverlayFuseFileSystem({ upper: layer === "upper" ? backing : upper, lower: layer === "lower" ? backing : lower });
            const file = await openFuseFile(fs, "/file", { flag: "r" });
            try {
                if (readiness === "absent" || readiness === "ENOTSUP")
                    await assert.rejects(fs.probeRead!(file.ino, file.fh), { code: "ENOTSUP" });
                else
                    assert.equal(await fs.probeRead!(file.ino, file.fh), readiness);
            }
            finally {
                await file.release();
                await fs.destroy();
            }
        });
    }
test("overlay FUSE copies retained lower inodes for writes and preserves previously opened readers", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/nested");
    await writeFuseFile(lower, "/nested/file", bytes("original"));
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const fs = overlay;
    const reader = await openFuseFile(fs, "/nested/file", { flag: "r" });
    const writer = await openFuseFile(fs, "/nested/file", { flag: "a", access: "readwrite" });
    await fs.write!(writer.ino, writer.fh, 2n, bytes("XY"));
    assert.equal(text(await fs.read(reader.ino, reader.fh, 0n, 20)), "original");
    assert.equal(text(await fs.read(writer.ino, writer.fh, 0n, 20)), "orXYinal");
    assert.equal(text(await readFuseFile(overlay, "/nested/file")), "orXYinal");
    assert.equal(text(await readFuseFile(lower, "/nested/file")), "original");
    await reader.release();
    await writer.release();
    await fs.destroy();
});
test("overlay FUSE merges directories and whiteouts lower entries without mutating lower", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/lower", bytes("l"));
    await writeFuseFile(upper, "/upper", bytes("u"));
    const overlay = createOverlayFuseFileSystem({ lower, upper }), fs = overlay;
    const dh = await fs.opendir(fs.root);
    const page = await fs.readdir(fs.root, dh, 0n, 10);
    assert.deepEqual(page.entries.map(entry => text(entry.name)).sort(), ["lower", "upper"]);
    await fs.releasedir(fs.root, dh);
    await fs.unlink!(fs.root, bytes("lower"));
    await assert.rejects(readFuseFile(fs, "/lower"), { code: "ENOENT" });
    await assert.rejects(readFuseFile(overlay, "/lower"), { code: "ENOENT" });
    assert.equal(text(await readFuseFile(lower, "/lower")), "l");
    const file = await fs.create!(fs.root, bytes("lower"), { flag: "wx" });
    await fs.write!(file.ino, file.fh, 0n, bytes("new"));
    await fs.release(file.ino, file.fh);
    await fs.forget(file.ino, 1);
    assert.equal(text(await readFuseFile(fs, "/lower")), "new");
    await fs.destroy();
});
test("overlay copy-up reads its source even when the requested destination handle is write-only", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("before"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const created = await fs.create!(fs.root, bytes("file"), { flag: "a", access: "write" });
    await fs.append!(created.ino, created.fh, bytes("!"));
    assert.equal(text(await readFuseFile(fs, "/file")), "before!");
    await assert.rejects(fs.read(created.ino, created.fh, 0n, 1), { code: "EBADF" });
    await fs.destroy();
});
test("overlay FUSE writes remain attached after file replacement and parent rename", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/dir");
    await writeFuseFile(lower, "/dir/file", bytes("old"));
    const overlay = createOverlayFuseFileSystem({ lower, upper }), fs = overlay;
    const parent = await fs.lookup(fs.root, bytes("dir"));
    const file = await fs.create!(parent.ino, bytes("file"), { flag: "a", access: "readwrite" });
    await fs.rename!(fs.root, bytes("dir"), fs.root, bytes("moved"));
    await fs.mkdir!(fs.root, bytes("dir"), 0o755);
    await fs.unlink!(parent.ino, bytes("file"));
    const replacement = await fs.create!(parent.ino, bytes("file"), { flag: "wx" });
    await fs.write!(file.ino, file.fh, 0n, bytes("held"));
    assert.equal(text(await fs.read(file.ino, file.fh, 0n, 10)), "held");
    assert.equal(text(await readFuseFile(fs, "/moved/file")), "");
    await fs.release(replacement.ino, replacement.fh);
    await fs.destroy();
});
test("overlay publication compares lower revisions at commit and preserves retained readers", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const before = await fs.lookup(fs.root, bytes("file"));
    const reader = await fs.open(before.ino);
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
        yield bytes("replacement");
        await writeFuseFile(lower, "/file", bytes("raced"));
    })(), { expected: before.attr.revision! }), { code: "EAGAIN" });
    await assert.rejects(readFuseFile(upper, "/file"), { code: "ENOENT" });
    const current = await fs.lookup(fs.root, bytes("file"));
    const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: current.attr.revision! });
    assert.equal(text(await readFuseFile(fs, "/file")), "new");
    assert.equal(text(await fs.read(before.ino, reader, 0n, 20)), "raced");
    assert.notEqual(published.ino, before.ino);
    await fs.destroy();
});
test.each(["file", "symlink"])("an upper directory hides a lower %s when enumerating", async (kind) => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    if (kind === "file") await writeFuseFile(lower, "/entry", bytes("hidden"));
    else await symlinkFusePath(lower, "/outside", "/entry");
    await mkdirFusePath(upper, "/entry");
    await writeFuseFile(upper, "/entry/child", bytes("visible"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const entry = await fs.lookup(fs.root, bytes("entry"));
    const dh = await fs.opendir(entry.ino);
    const page = await fs.readdir(entry.ino, dh, 0n, 10);
    assert.deepEqual(page.entries.map(entry => text(entry.name)), ["child"]);
    await fs.releasedir(entry.ino, dh);
    await fs.forget(entry.ino, 1);
    await fs.destroy();
    await upper.destroy();
    await lower.destroy();
});
test("overlay copy-up from a readonly lower preserves metadata and allows upper writes", async () => {
    const storage = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await mkdirFusePath(storage, "/dir");
    await writeFuseFile(storage, "/dir/file", bytes("old"));
    await setattrFusePath(storage, "/dir/file", { atimeNs: 123000000n, mtimeNs: 456000000n });
    await setattrFusePath(storage, "/dir", { atimeNs: 234000000n, mtimeNs: 567000000n });
    const fs = createOverlayFuseFileSystem({ lower: createReadOnlyFuseFileSystem(storage), upper });
    const entry = await fs.lookup(fs.root, bytes("dir"));
    const file = await fs.lookup(entry.ino, bytes("file"));
    const reader = await fs.open(file.ino);
    const writer = await fs.open(file.ino, { access: "write" });
    assert.equal((await fs.getattr(file.ino)).mtimeNs, 456000000n);
    await fs.setattr!(file.ino, { mode: 0o600 }, reader);
    assert.equal((await statFusePath(storage, "/dir/file")).mode! & 0o777, 0o666);
    await fs.write!(file.ino, writer, 0n, bytes("new"));
    assert.equal(text(await readFuseFile(storage, "/dir/file")), "old");
    await fs.destroy();
});
test("overlay publishes conditionally over a readonly lower and validates ancestor bindings at commit", async () => {
    const storage = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await mkdirFusePath(storage, "/dir");
    await writeFuseFile(storage, "/dir/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower: createReadOnlyFuseFileSystem(storage), upper });
    const dir = await fs.lookup(fs.root, bytes("dir")), file = await fs.lookup(dir.ino, bytes("file"));
    await assert.rejects(fs.publish!(dir.ino, bytes("file"), (async function* () {
        yield bytes("new");
        await renameFusePath(storage, "/dir", "/old");
        await mkdirFusePath(storage, "/dir");
    })(), { expected: file.attr.revision!, ancestors: [{ parent: fs.root, name: bytes("dir"), ino: dir.ino }] }), { code: "EAGAIN" });
    await fs.destroy();
    const next = createOverlayFuseFileSystem({ lower: createReadOnlyFuseFileSystem(storage), upper: createMemoryFuseFileSystem() });
    const old = await next.lookup(next.root, bytes("old")), target = await next.lookup(old.ino, bytes("file"));
    await next.publish!(old.ino, bytes("file"), (async function* () { yield bytes("done"); })(), { expected: target.attr.revision! });
    assert.equal(text(await readFuseFile(next, "/old/file")), "done");
    await next.destroy();
});
test("overlay publication rejects identity preservation before acquiring the source and supports conditional symlinks", async () => {
    const fs = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: createMemoryFuseFileSystem() });
    let started = false;
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { started = true; yield bytes("no"); })(), { expected: null, preserveIdentity: true }), { code: "ENOTSUP" });
    assert.equal(started, false);
    const first = await fs.publishSymlink!(fs.root, bytes("link"), bytes("one"), { expected: null });
    await fs.publishSymlink!(fs.root, bytes("link"), bytes("two"), { expected: first.attr.revision! });
    assert.equal(text(await fs.readlink(first.ino)), "one");
    const current = await fs.lookup(fs.root, bytes("link"));
    assert.equal(text(await fs.readlink(current.ino)), "two");
    await fs.destroy();
});
test("overlay creation cleanup owns its directory beyond the borrowed view lifetime", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower, upper }), fs = overlay;
    const dir = await fs.mkdir!(fs.root, bytes("scratch"), 0o700, { ownCleanup: true });
    assert.ok(dir.cleanup);
    const file = await fs.create!(dir.ino, bytes("file"), { flag: "wx" });
    await fs.write!(file.ino, file.fh, 0n, bytes("temporary"));
    await fs.checkTreeCleanup!(dir.cleanup, dir.ino);
    await fs.destroy();
    await dir.cleanup.remove();
    await dir.cleanup.remove();
    await assert.rejects(statFusePath(upper, "/scratch"), { code: "ENOENT" });
    await assert.rejects(statFusePath(overlay, "/scratch"), { code: "EBADF" });
});
test("overlay cleanup follows retained parents but refuses replacement directories", async () => {
    const upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper });
    const parent = await fs.mkdir!(fs.root, bytes("parent"), 0o700);
    const dir = await fs.mkdir!(parent.ino, bytes("scratch"), 0o700, { ownCleanup: true });
    await fs.rename!(fs.root, bytes("parent"), fs.root, bytes("moved"));
    await dir.cleanup!.remove();
    await assert.rejects(statFusePath(upper, "/moved/scratch"), { code: "ENOENT" });
    const next = await fs.mkdir!(parent.ino, bytes("scratch"), 0o700, { ownCleanup: true });
    await fs.rename!(parent.ino, bytes("scratch"), parent.ino, bytes("old"));
    await fs.mkdir!(parent.ino, bytes("scratch"), 0o700);
    await assert.rejects(next.cleanup!.remove(), { code: "EAGAIN" });
    assert.equal((await statFusePath(upper, "/moved/scratch")).type, "directory");
    await fs.destroy();
});
test.each([false, true])("overlay mode restoration retains forgotten guarded ancestors, replaced=%s", async replaced => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const fs = createOverlayFuseFileSystem({ upper, lower });
    const parent = await fs.mkdir!(fs.root, bytes("work"), 0o755);
    const dir = await fs.mkdir!(parent.ino, bytes("dir"), 0o700, {
        restoreMode: 0o555, ancestors: [{ parent: fs.root, name: bytes("work"), ino: parent.ino }],
    });
    await fs.forget(dir.ino, 1);
    await fs.forget(parent.ino, 1);
    if (replaced) {
        await renameFusePath(upper, "/work", "/moved");
        await mkdirFusePath(upper, "/work");
        await assert.rejects(dir.modeRestore!.restore(), { code: "EAGAIN" });
        assert.equal((await statFusePath(upper, "/moved/dir")).mode! & 0o777, 0o700);
    } else {
        await dir.modeRestore!.restore();
        assert.equal((await statFusePath(upper, "/work/dir")).mode! & 0o777, 0o555);
    }
    await fs.destroy(); await upper.destroy(); await lower.destroy();
});
test("overlay revisions stay stable and upper in-place publication updates retained readers", async () => {
    const upper = createMemoryFuseFileSystem();
    await writeFuseFile(upper, "/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper });
    const file = await fs.lookup(fs.root, bytes("file")), reader = await fs.open(file.ino);
    assert.equal((await fs.getattr(file.ino)).revision, file.attr.revision);
    const next = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: file.attr.revision!, preserveIdentity: true });
    assert.equal(next.ino, file.ino);
    assert.equal(text(await fs.read(file.ino, reader, 0n, 3)), "new");
    assert.equal((await fs.getattr(file.ino)).revision, next.attr.revision);
    await fs.destroy();
});
for (const layer of ["upper", "lower"] as const)
    for (const routed of [false, true])
        for (const scoped of [false, true]) {
            test(`overlay ${layer} revision survives forgotten lookup (routed=${routed}, scoped=${scoped})`, async () => {
                const memory = createMemoryFuseFileSystem();
                await writeFuseFile(memory, "/file", bytes("old"));
                let selected = routed ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]) : memory;
                if (scoped)
                    selected = scopeFuseFileSystem(selected, () => { }, new AbortController().signal);
                const fs = createOverlayFuseFileSystem({ upper: layer === "upper" ? selected : createMemoryFuseFileSystem(),
                    lower: layer === "lower" ? selected : createMemoryFuseFileSystem() });
                try {
                    const first = await statFusePath(fs, "/file");
                    const next = await openFuseFile(fs, "/file", { flag: "r" });
                    assert.equal(next.attr.revision, first.revision);
                    await next.release();
                    await writeFuseFile(memory, "/file", bytes("new"));
                    const changed = await statFusePath(fs, "/file");
                    assert.notEqual(changed.revision, first.revision);
                    await renameFusePath(memory, "/file", "/old");
                    await writeFuseFile(memory, "/file", bytes("new"));
                    assert.notEqual((await statFusePath(fs, "/file")).revision, changed.revision);
                }
                finally {
                    await fs.destroy();
                    await selected.destroy();
                }
            });
        }
test("overlay receipt changes when an identical upper file replaces the lower view", async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("same"));
    const fs = createOverlayFuseFileSystem({ upper, lower });
    try {
        const previous = (await statFusePath(fs, "/file")).revision;
        await writeFuseFile(upper, "/file", bytes("same"));
        assert.notEqual((await statFusePath(fs, "/file")).revision, previous);
        await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { yield new Uint8Array(); })(), { expected: previous! }), { code: "EAGAIN" });
        assert.equal(text(await readFuseFile(fs, "/file")), "same");
    }
    finally {
        await fs.destroy();
    }
});
for (const mutation of ["create", "publish"] as const)
    test(`overlay ${mutation} receipt survives forgetting before observation`, async () => {
        const fs = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createMemoryFuseFileSystem() });
        try {
            const file = mutation === "create" ? await fs.create!(fs.root, bytes("file"), { flag: "wx" }) : undefined;
            if (file)
                await fs.release(file.ino, file.fh);
            const created = file ?? await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("old"); })(), { expected: null });
            await fs.forget(created.ino, 1);
            assert.equal((await statFusePath(fs, "/file")).revision, created.attr.revision);
            const next = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: created.attr.revision! });
            await fs.forget(next.ino, 1);
            assert.equal(text(await readFuseFile(fs, "/file")), "new");
        }
        finally {
            await fs.destroy();
        }
    });
test("overlay refuses stale guarded create before copy-up", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("original"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", expected: null }), { code: "EEXIST" });
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    assert.equal(text(await readFuseFile(fs, "/file")), "original");
    await fs.destroy();
});
test("overlay removal accepts a retained revision after its lookup is forgotten", async () => {
    const lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
    const observed = await statFusePath(fs, "/file");
    await removeFusePath(fs, "/file", { expected: observed.revision! });
    await assert.rejects(readFuseFile(fs, "/file"), { code: "ENOENT" });
    assert.equal(text(await readFuseFile(lower, "/file")), "old");
    await fs.destroy();
});
test("overlay publication cleanup retains authority after forgetting its entry", async () => {
    const lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
    const original = await fs.lookup(fs.root, bytes("file"));
    const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: original.attr.revision!, ownCleanup: true });
    await fs.forget(original.ino, 1);
    await fs.forget(published.ino, 1);
    await published.cleanup!.remove();
    await assert.rejects(readFuseFile(fs, "/file"), { code: "ENOENT" });
    assert.equal(text(await readFuseFile(lower, "/file")), "old");
    await fs.destroy();
});
test("overlay publication permits producer scratch operations without releasing destination guards", async () => {
    const fs = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: createMemoryFuseFileSystem() });
    const published = await fs.publish!(fs.root, bytes("file"), (async function* () {
        const scratch = await fs.createAnonymous!(fs.root, 0o600);
        await fs.write!(scratch.ino, scratch.fh, 0n, bytes("new"));
        yield await fs.read(scratch.ino, scratch.fh, 0n, 3);
        await fs.release(scratch.ino, scratch.fh);
        await fs.forget(scratch.ino, 1);
    })(), { expected: null });
    assert.equal(text(await readFuseFile(fs, "/file")), "new");
    await fs.forget(published.ino, 1);
    await fs.destroy();
}, 1000);
for (const sourceLayer of ["upper", "lower"] as const)
    for (const backupLayer of ["upper", "lower", "missing"] as const)
        test(`overlay publication backs up ${sourceLayer} source over ${backupLayer} destination`, async () => {
            const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
            await writeFuseFile((sourceLayer === "upper" ? upper : lower), "/file", bytes("old"));
            if (backupLayer !== "missing")
                await writeFuseFile((backupLayer === "upper" ? upper : lower), "/backup", bytes("prior"));
            const fs = createOverlayFuseFileSystem({ lower, upper });
            const original = await fs.lookup(fs.root, bytes("file"));
            const backup = backupLayer === "missing" ? undefined : await fs.lookup(fs.root, bytes("backup"));
            await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup?.attr.revision ?? null } });
            assert.equal(text(await readFuseFile(fs, "/file")), "new");
            assert.equal(text(await readFuseFile(fs, "/backup")), "old");
            if (sourceLayer === "lower")
                assert.equal(text(await readFuseFile(lower, "/file")), "old");
            if (backupLayer === "lower")
                assert.equal(text(await readFuseFile(lower, "/backup")), "prior");
            await fs.destroy();
        });
for (const sourceLayer of ["upper", "lower"] as const)
    test(`overlay backup snapshots ${sourceLayer} bytes independently of retained writers`, async () => {
        const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        const backing = sourceLayer === "upper" ? upper : lower;
        await writeFuseFile(backing, "/file", bytes("old"));
        await writeFuseFile(upper, "/backup", bytes("prior"));
        const fs = createOverlayFuseFileSystem({ lower, upper });
        const original = await fs.lookup(fs.root, bytes("file"));
        const reader = await fs.open(original.ino);
        const backingWriter = await openFuseFile(backing, "/file", { flag: "a", access: "readwrite" });
        const previousBackup = await fs.lookup(fs.root, bytes("backup"));
        const backupWriter = await fs.open(previousBackup.ino, { access: "readwrite" });
        try {
            const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: previousBackup.attr.revision! } });
            const backup = await fs.lookup(fs.root, bytes("backup"));
            assert.notEqual(backup.ino, original.ino);
            assert.notEqual(backup.ino, previousBackup.ino);
            assert.equal((await fs.getattr(original.ino)).nlink, 0n);
            await backing.write!(backingWriter.ino, backingWriter.fh, 0n, bytes("edit"));
            await fs.write!(previousBackup.ino, backupWriter, 0n, bytes("other"));
            assert.equal(text(await fs.read(original.ino, reader, 0n, 8)), "edit");
            assert.equal(text(await readFuseFile(fs, "/backup")), "old");
            assert.equal(text(await readFuseFile(fs, "/file")), "new");
            await fs.forget(backup.ino, 1);
            await fs.forget(published.ino, 1);
        }
        finally {
            await backingWriter.release();
            await fs.destroy();
        }
    });
for (const sourceLayer of ["upper", "lower"] as const)
    test(`overlay retains writable ${sourceLayer} handles on a detached replacement inode`, async () => {
        const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        await writeFuseFile((sourceLayer === "upper" ? upper : lower), "/file", bytes("old"));
        const fs = createOverlayFuseFileSystem({ lower, upper });
        const original = await fs.lookup(fs.root, bytes("file"));
        const writer = await fs.open(original.ino, { access: "readwrite" });
        try {
            const expected = (await fs.getattr(original.ino, writer)).revision!;
            await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected, backup: { parent: fs.root, name: bytes("backup"), expected: null } });
            assert.equal((await fs.getattr(original.ino, writer)).nlink, 0n);
            await fs.write!(original.ino, writer, 0n, bytes("edit"));
            assert.equal(text(await fs.read(original.ino, writer, 0n, 8)), "edit");
            assert.equal(text(await readFuseFile(fs, "/backup")), "old");
            assert.equal(text(await readFuseFile(fs, "/file")), "new");
        }
        finally {
            await fs.destroy();
        }
    });
for (const changed of ["file", "backup"] as const)
    test(`overlay backup publication rejects ${changed} changed by its producer and retires copy-up`, async () => {
        const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        await writeFuseFile(lower, "/file", bytes("old"));
        await writeFuseFile(lower, "/backup", bytes("prior"));
        const fs = createOverlayFuseFileSystem({ lower, upper });
        const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
        await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
            await writeFuseFile(lower, '/' + changed, bytes("outsider"));
            yield bytes("new");
        })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } }), { code: "EAGAIN" });
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
        assert.equal(text(await readFuseFile(fs, "/file")), changed === "file" ? "outsider" : "old");
        assert.equal(text(await readFuseFile(fs, "/backup")), changed === "backup" ? "outsider" : "prior");
        await fs.destroy();
    });
for (const sourceLayer of ["upper", "lower"] as const)
    for (const changed of ["file", "backup"] as const)
        test(`overlay backup compares retained ${sourceLayer} ${changed} writes before its atomic commit`, async () => {
            const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
            const backing = sourceLayer === "upper" ? upper : lower;
            await writeFuseFile(backing, "/file", bytes("old"));
            await writeFuseFile(backing, "/backup", bytes("prior"));
            const writer = await openFuseFile(backing, "/" + changed, { flag: "a", access: "readwrite" });
            const fs = createOverlayFuseFileSystem({ lower, upper });
            const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
            try {
                await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
                    yield bytes("new");
                    await backing.write!(writer.ino, writer.fh, 0n, bytes("outsider"));
                })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } }), { code: "EAGAIN" });
                assert.equal(text(await readFuseFile(fs, "/file")), changed === "file" ? "outsider" : "old");
                assert.equal(text(await readFuseFile(fs, "/backup")), changed === "backup" ? "outsider" : "prior");
                if (sourceLayer === "lower")
                    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
            }
            finally {
                await writer.release();
                await fs.destroy();
            }
        });
for (const missing of ["inspection", "backup"] as const)
    test(`overlay refuses unsupported ${missing} before backup publication consumes its producer`, async () => {
        let lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        await writeFuseFile(lower, "/file", bytes("old"));
        await writeFuseFile(lower, "/backup", bytes("prior"));
        if (missing === "inspection")
            lower = { ...lower };
        else {
            const core = upper, publish = core.publish!;
            core.publish = (parent, name, source, options) => {
                if (options.backup)
                    throw new FsError("ENOTSUP");
                return publish(parent, name, source, options);
            };
        }
        const fs = createOverlayFuseFileSystem({ lower, upper });
        const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
        let consumed = false;
        try {
            await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { consumed = true; yield bytes("new"); })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! } }), { code: "ENOTSUP" });
            assert.equal(consumed, false);
            assert.equal(text(await readFuseFile(fs, "/file")), "old");
            assert.equal(text(await readFuseFile(fs, "/backup")), "prior");
            assert.deepEqual(await readFuseDirectory(upper, "/"), []);
        }
        finally {
            await fs.destroy();
        }
    });
test("overlay owned create follows its writes and refuses a replacement during cleanup", async () => {
    const upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper });
    const created = await fs.create!(fs.root, bytes("file"), { flag: "wx", expected: null, ownCleanup: true });
    await fs.write!(created.ino, created.fh, 0n, bytes("owned"));
    await fs.release(created.ino, created.fh);
    await fs.forget(created.ino, 1);
    await removeFusePath(upper, "/file");
    await writeFuseFile(upper, "/file", bytes("outsider"));
    await assert.rejects(created.cleanup!.remove(), { code: "EAGAIN" });
    assert.equal(text(await readFuseFile(fs, "/file")), "outsider");
    await fs.destroy();
});
test("overlay lower identity-preserving publication retains its token and upper readers acquired by the producer", async () => {
    const lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
    const original = await fs.lookup(fs.root, bytes("file"));
    assert.equal(original.attr.preserveIdentityPublication, true);
    let reader: Awaited<ReturnType<typeof fs.open>> | undefined;
    const published = await fs.publish!(fs.root, bytes("file"), (async function* () {
        reader = await fs.open(original.ino);
        yield bytes("new");
    })(), { expected: original.attr.revision!, preserveIdentity: true });
    assert.equal(published.ino, original.ino);
    assert.equal(text(await fs.read(original.ino, reader!, 0n, 3)), "new");
    assert.equal(text(await readFuseFile(lower, "/file")), "old");
    await fs.destroy();
});
test.each(["reader", "writer"] as const)("failed overlay publication preserves a concurrently opened %s", async access => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("original"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const original = await fs.lookup(fs.root, bytes("file"));
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    const failure = new Error("producer failed");
    try {
        await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
            handle = await fs.open(original.ino, { access: access === "reader" ? "read" : "readwrite" });
            yield bytes("uncommitted");
            throw failure;
        })(), { expected: original.attr.revision!, preserveIdentity: true }), error => error === failure);
        if (access === "writer") await fs.write!(original.ino, handle!, 0n, bytes("written!"));
        assert.equal(text(await fs.read(original.ino, handle!, 0n, 8)), access === "writer" ? "written!" : "original");
        assert.equal(text(await readFuseFile(fs, "/file")), access === "writer" ? "written!" : "original");
        assert.equal(text(await readFuseFile(lower, "/file")), "original");
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});
for (const blocker of ["reader", "hardlink"] as const)
    test(`overlay refuses lower identity preservation with a retained ${blocker}`, async () => {
        const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        await writeFuseFile(lower, "/file", bytes("old"));
        if (blocker === "hardlink")
            await linkFusePath(lower, "/file", "/alias");
        const fs = createOverlayFuseFileSystem({ lower, upper });
        const original = await fs.lookup(fs.root, bytes("file"));
        if (blocker === "reader")
            await fs.open(original.ino);
        assert.equal((await fs.getattr(original.ino)).preserveIdentityPublication, false);
        let consumed = false;
        await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { consumed = true; yield bytes("new"); })(), { expected: original.attr.revision!, preserveIdentity: true }), { code: "ENOTSUP" });
        assert.equal(consumed, false);
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
        await fs.destroy();
    });
test("overlay failed backup copy-up preserves an upper replacement made by the producer", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower, upper }), original = await fs.lookup(fs.root, bytes("file"));
    const failure = new Error("producer failed");
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
        yield bytes("uncommitted");
        await removeFusePath(upper, "/file");
        await writeFuseFile(upper, "/file", bytes("outsider"));
        throw failure;
    })(), { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null } }), error => error === failure);
    assert.equal(text(await readFuseFile(fs, "/file")), "outsider");
    await assert.rejects(readFuseFile(fs, "/backup"), { code: "ENOENT" });
    await fs.destroy();
});
test("overlay reader acquisition waits for an identity-preserving copy-up before opening", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("old"));
    const upperCore = upper, publish = upperCore.publish!.bind(upperCore);
    let copied!: () => void, resume!: () => void;
    const entered = new Promise<void>(resolve => { copied = resolve; }), gate = new Promise<void>(resolve => { resume = resolve; });
    upperCore.publish = async (...args) => {
        const result = await publish(...args);
        if (args[3].ownCleanup) {
            copied();
            await gate;
        }
        return result;
    };
    const fs = createOverlayFuseFileSystem({ lower, upper }), original = await fs.lookup(fs.root, bytes("file"));
    let reader: ReturnType<typeof fs.open> | undefined = undefined;
    const writing = fs.publish!(fs.root, bytes("file"), (async function* () { await reader; yield bytes("new"); })(), { expected: original.attr.revision!, preserveIdentity: true });
    await entered;
    reader = fs.open(original.ino);
    resume();
    await writing;
    assert.equal(text(await fs.read(original.ino, await reader, 0n, 3)), "new");
    await fs.destroy();
}, 1000);
for (const changed of ["file", "backup"] as const)
    test(`overlay publication cannot resurrect a lower ${changed} removed by its producer`, async () => {
        const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        await writeFuseFile(lower, "/file", bytes("old"));
        await writeFuseFile(lower, "/backup", bytes("prior"));
        const fs = createOverlayFuseFileSystem({ lower, upper });
        const original = await fs.lookup(fs.root, bytes("file")), backup = await fs.lookup(fs.root, bytes("backup"));
        try {
            await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
                await fs.unlink!(fs.root, bytes(changed));
                yield bytes("new");
            })(), { expected: original.attr.revision!, ...(changed === "backup" ? {
                    backup: { parent: fs.root, name: bytes("backup"), expected: backup.attr.revision! },
                } : {}) }), { code: "EAGAIN" });
            await assert.rejects(readFuseFile(fs, "/" + changed), { code: "ENOENT" });
            assert.equal(text(await readFuseFile(fs, changed === "file" ? "/backup" : "/file")), changed === "file" ? "prior" : "old");
            assert.deepEqual(await readFuseDirectory(upper, "/"), []);
            assert.equal(text(await readFuseFile(lower, "/file")), "old");
            assert.equal(text(await readFuseFile(lower, "/backup")), "prior");
        }
        finally {
            await fs.destroy();
        }
    });
test("overlay publication preserves a concurrent lower removal while its producer is suspended", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("old"));
    const fs = createOverlayFuseFileSystem({ lower, upper }), original = await fs.lookup(fs.root, bytes("file"));
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
    const publishing = fs.publish!(fs.root, bytes("file"), (async function* () {
        enter();
        await held;
        yield bytes("new");
    })(), { expected: original.attr.revision! });
    const rejected = assert.rejects(publishing, { code: "EAGAIN" });
    await entered;
    try {
        await fs.unlink!(fs.root, bytes("file"));
    }
    finally {
        resume();
    }
    try {
        await rejected;
        await assert.rejects(readFuseFile(fs, "/file"), { code: "ENOENT" });
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    }
    finally {
        await fs.destroy();
    }
}, 1000);
for (const changed of ["file", "backup", "missing"] as const) {
  test(`overlay publication refuses a replaced opaque parent for ${changed}`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/dir");
    await writeFuseFile(lower, "/dir/file", bytes("old"));
    await writeFuseFile(lower, "/dir/backup", bytes("prior"));
    const fs = createOverlayFuseFileSystem({ upper, lower });
    const parent = await fs.lookup(fs.root, bytes("dir"));
    const original = await fs.lookup(parent.ino, bytes("file")), backup = await fs.lookup(parent.ino, bytes("backup"));
    try {
      await assert.rejects(fs.publish!(parent.ino, bytes(changed === "missing" ? "missing" : "file"), (async function* () {
        await removeFusePath(fs, "/dir", { recursive: true });
        await mkdirFusePath(fs, "/dir");
        yield bytes("new");
      })(), { expected: changed === "missing" ? null : original.attr.revision!, ...(changed === "backup" ? {
        backup: { parent: parent.ino, name: bytes("backup"), expected: backup.attr.revision! }
      } : {}) }), error => ["EAGAIN", "ENOENT"].includes((error as { code: string }).code));
      assert.deepEqual(await readFuseDirectory(upper, "/dir"), []);
      assert.equal(text(await readFuseFile(lower, "/dir/file")), "old");
      assert.equal(text(await readFuseFile(lower, "/dir/backup")), "prior");
    } finally { await fs.destroy(); }
  });
}
for (const writeOperation of ["write", "append"] as const)
    for (const existing of [false, true]) {
        test(`overlay refuses missing ${writeOperation} before copy-up or creation, existing ${existing}`, async () => {
            const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
            if (existing)
                await writeFuseFile(lower, "/file", bytes("original"));
            const native = { ...upper };
            delete native[writeOperation];
            const fs = createOverlayFuseFileSystem({ lower, upper: native });
            try {
                await assert.rejects(openFuseFile(fs, "/file", { flag: writeOperation === "append" ? "a" : "w", writeOperation }), { code: "ENOTSUP" });
                await assert.rejects(statFusePath(upper, "/file"), { code: "ENOENT" });
                if (existing)
                    assert.equal(text(await readFuseFile(lower, "/file")), "original");
                else
                    await assert.rejects(statFusePath(lower, "/file"), { code: "ENOENT" });
            }
            finally {
                await fs.destroy();
            }
        });
    }
test("overlay refuses invalid requested payload operations before copy-up", async () => {
    const lower = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("original"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const entry = await fs.lookup(fs.root, bytes("file"));
    try {
        await assert.rejects(async () => fs.open(entry.ino, { access: "write", writeOperation: "destroy" as never }), { code: "EINVAL" });
        await assert.rejects(async () => fs.create!(fs.root, bytes("new"), { flag: "w", writeOperation: "destroy" as never }), { code: "EINVAL" });
        await assert.rejects(statFusePath(upper, "/file"), { code: "ENOENT" });
        await assert.rejects(statFusePath(upper, "/new"), { code: "ENOENT" });
        assert.equal(text(await readFuseFile(lower, "/file")), "original");
    }
    finally {
        await fs.forget(entry.ino, 1);
        await fs.destroy();
    }
});

test("overlay retries a lookup whose upper miss became stale during copy-up", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("before"));
    const fs = createOverlayFuseFileSystem({ upper, lower });
    const original = await fs.lookup(fs.root, bytes("file"));
    let resume!: () => void, missed!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; }), reached = new Promise<void>(resolve => { missed = resolve; });
    const lookup = upper.lookup.bind(upper); let block = true;
    upper.lookup = async (...args) => {
        try { return await lookup(...args); }
        catch (error) {
            if (block && text(args[1]) === "file") { block = false; missed(); await paused; }
            throw error;
        }
    };
    const pending = fs.lookup(fs.root, bytes("file"));
    const outcome = pending.then(value => value, error => error);
    await reached;
    const fh = await fs.open(original.ino, { access: "write" });
    await fs.write!(original.ino, fh, 0n, bytes("new"));
    resume();
    try {
        assert.equal((await outcome).ino, original.ino);
        const current = await fs.lookup(fs.root, bytes("file"));
        assert.equal(current.ino, original.ino);
        assert.equal(text(await readFuseFile(fs, "/file")), "newore");
    } finally { await fs.release(original.ino, fh); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay lookup during upper copy-up commit retries without splitting identity", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("before"));
    const fs = createOverlayFuseFileSystem({ upper, lower });
    const original = await fs.lookup(fs.root, bytes("file"));
    const publish = upper.publish!.bind(upper);
    let during: unknown;
    upper.publish = async (...args) => {
        const result = await publish(...args);
        during = await fs.lookup(fs.root, bytes("file")).then(value => value, error => error);
        return result;
    };
    const fh = await fs.open(original.ino, { access: "write" });
    try {
        assert.ok(during instanceof FsError && during.code === "EAGAIN");
        assert.equal((await fs.lookup(fs.root, bytes("file"))).ino, original.ino);
    } finally { await fs.release(original.ino, fh); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay rejects writable directory open before materializing upper directories", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/dir");
    const fs = createOverlayFuseFileSystem({ upper, lower });
    const directory = await fs.lookup(fs.root, bytes("dir"));
    try {
        await assert.rejects(fs.open(directory.ino, { access: "write" }), { code: "EISDIR" });
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay lookup retries after a lower lookup callback completes copy-up", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("before"));
    const fs = createOverlayFuseFileSystem({ upper, lower });
    const original = await fs.lookup(fs.root, bytes("file"));
    const lookup = lower.lookup.bind(lower); let copied = false;
    lower.lookup = async (...args) => {
        const result = await lookup(...args);
        if (!copied && text(args[1]) === "file") {
            copied = true;
            const fh = await fs.open(original.ino, { access: "write" });
            try { await fs.write!(original.ino, fh, 0n, bytes("new")); }
            finally { await fs.release(original.ino, fh); }
        }
        return result;
    };
    try {
        assert.equal((await fs.lookup(fs.root, bytes("file"))).ino, original.ino);
        assert.equal(text(await readFuseFile(fs, "/file")), "newore");
        assert.equal(copied, true);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test.each(["/a", "/a/b"])("refuses copy-up before creating ancestors when %s denies writes", async (denied) => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/a/b", { recursive: true });
  await writeFuseFile(lower, "/a/b/file", bytes("original"));
  const directory = await resolveFusePath(lower, denied);
  await lower.setattr!(directory.ino, { mode: 0o555 }); await directory.forget();
  const sourceOpen = vi.spyOn(lower, "open");
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await resolveFusePath(fs, "/a/b/file");
    await expect(fs.access(file.ino, 2)).rejects.toMatchObject({ code: "EACCES" });
    await expect(fs.open(file.ino, { access: "write" })).rejects.toMatchObject({ code: "EACCES" });
    expect(sourceOpen).not.toHaveBeenCalled();
    await expect(upper.lookup(upper.root, bytes("a"))).rejects.toMatchObject({ code: "ENOENT" });
    await fs.access(file.ino, 4); await file.forget();
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink refuses a lower entry created while upper is pending", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const symlink = upper.symlink!;
  upper.symlink = async (...args) => { enter(); await ready; return symlink(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const pending = fs.symlink!(fs.root, bytes("link"), bytes("target"));
    await entered;
    await writeFuseFile(lower, "/link", bytes("concurrent"));
    release();
    await assert.rejects(pending, { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("link")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/link"), bytes("concurrent"));
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay setattr checks lower revision at the upper commit after forget", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const setattr = upper.setattr!;
  upper.setattr = async (...args) => { enter(); await ready; return setattr(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const pending = fs.setattr!(file.ino, { size: 3n, mode: 0o600 }, undefined, { expected: file.attr.revision! });
    await entered; await fs.forget(file.ino, 1); await writeFuseFile(lower, "/file", bytes("changed")); release();
    await assert.rejects(pending, { code: "EAGAIN" });
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("changed"));
    await assert.rejects(fs.getattr(file.ino), { code: "EBADF" });
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay conditional setattr preserves a concurrent upper write after copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const publish = upper.publish!;
  upper.publish = async (...args) => { const result = await publish(...args); await writeFuseFile(upper, "/file", bytes("concurrent")); return result; };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.setattr!(file.ino, { size: 3n }, undefined, { expected: file.attr.revision! }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("concurrent"));
    await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink retains its parent while the backing commit is pending", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const parent = await fs.lookup(fs.root, bytes("dir"));
  const symlink = upper.symlink!;
  upper.symlink = async (...args) => { await fs.forget(parent.ino, 1); return symlink(...args); };
  try {
    const link = await fs.symlink!(parent.ino, bytes("link"), bytes("target"));
    assert.deepEqual(await fs.readlink(link.ino), bytes("target"));
    await fs.forget(link.ino, 1);
    await assert.rejects(fs.getattr(parent.ino), { code: "EBADF" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink refuses unobservable lower absence before copying its parent", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  const fs = createOverlayFuseFileSystem({ lower: { ...lower }, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("dir"));
    await assert.rejects(fs.symlink!(parent.ino, bytes("link"), bytes("target")), { code: "ENOTSUP" });
    await assert.rejects(upper.lookup(upper.root, bytes("dir")), { code: "ENOENT" });
    await fs.forget(parent.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay mkdir refuses a lower entry created while upper is pending", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const mkdir = upper.mkdir!;
  upper.mkdir = async (...args) => { enter(); await ready; return mkdir(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const pending = fs.mkdir!(fs.root, bytes("directory"), 0o755);
    await entered;
    await writeFuseFile(lower, "/directory", bytes("concurrent"));
    release();
    await assert.rejects(pending, { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("directory")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/directory"), bytes("concurrent"));
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay exclusive create refuses unobservable lower absence before copying its parent", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  const create = upper.create!;
  upper.create = async (...args) => { await writeFuseFile(lower, "/dir/file", bytes("concurrent")); return create(...args); };
  const fs = createOverlayFuseFileSystem({ lower: { ...lower }, upper });
  try {
    await assert.rejects(writeFuseFile(fs, "/dir/file", bytes("new"), { flag: "wx" }), { code: "ENOTSUP" });
    await assert.rejects(upper.lookup(upper.root, bytes("dir")), { code: "ENOENT" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay create retains its parent while the backing commit is pending", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const parent = await fs.lookup(fs.root, bytes("dir"));
  const create = upper.create!;
  upper.create = async (...args) => { await fs.forget(parent.ino, 1); return create(...args); };
  try {
    const file = await fs.create!(parent.ino, bytes("file"), { flag: "wx", access: "write" });
    await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
    await assert.rejects(fs.getattr(parent.ino), { code: "EBADF" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay append refuses unobservable lower absence before copying its parent", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  const create = upper.create!;
  upper.create = async (...args) => { await writeFuseFile(lower, "/dir/file", bytes("prefix")); return create(...args); };
  const fs = createOverlayFuseFileSystem({ lower: { ...lower }, upper });
  try {
    await assert.rejects(writeFuseFile(fs, "/dir/file", bytes("suffix"), { flag: "a" }), { code: "ENOTSUP" });
    await assert.rejects(upper.lookup(upper.root, bytes("dir")), { code: "ENOENT" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay anonymous creation checks parent and mode before copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const created = await lower.mkdir!(lower.root, bytes("parent"), 0o555); await lower.forget(created.ino, 1);
  await writeFuseFile(lower, "/file", bytes("data"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent")), file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.createAnonymous!(fs.root, 0o10000), { code: "EINVAL" });
    await assert.rejects(fs.createAnonymous!(file.ino, 0o600), { code: "ENOTDIR" });
    await assert.rejects(fs.createAnonymous!(parent.ino, 0o600), { code: "EACCES" });
    await assert.rejects(upper.lookup(upper.root, bytes("parent")), { code: "ENOENT" });
    await fs.forget(parent.ino, 1); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay anonymous cancellation after backing acquisition releases private file", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const cancel = new AbortController(); let releases = 0;
  const create = upper.createAnonymous!, release = upper.release;
  upper.createAnonymous = async (...args) => { const file = await create(...args); cancel.abort(); return file; };
  upper.release = async (...args) => { releases++; await release(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await assert.rejects(fs.createAnonymous!(fs.root, 0o600, { signal: cancel.signal }), { name: "AbortError" });
    assert.equal(releases, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink publication checks target before copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const dir = await lower.mkdir!(lower.root, bytes("parent"), 0o755); await lower.forget(dir.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent"));
    for (const target of [bytes(""), bytes("invalid\0target")]) await assert.rejects(fs.publishSymlink!(parent.ino, bytes("link"), target, { expected: null }), { code: "EINVAL" });
    await assert.rejects(upper.lookup(upper.root, bytes("parent")), { code: "ENOENT" }); await fs.forget(parent.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay append preserves ordinary copy-on-write for an existing external lower file", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("prefix"));
  const fs = createOverlayFuseFileSystem({ lower: { ...lower }, upper });
  try {
    const file = await fs.create!(fs.root, bytes("file"), { flag: "a", access: "write" });
    await fs.append!(file.ino, file.fh, bytes("suffix"));
    await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("prefixsuffix"));
    assert.deepEqual(await readFuseFile(lower, "/file"), bytes("prefix"));
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay hardlinks refuse lower revision races at the upper commit", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/source", bytes("source"));
  await writeFuseFile(lower, "/target", bytes("before"));
  const link = upper.link!;
  upper.link = async (...args) => {
    await writeFuseFile(lower, "/target", bytes("concurrent"));
    return link(...args);
  };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const source = await fs.lookup(fs.root, bytes("source")), target = await fs.lookup(fs.root, bytes("target"));
    await expect(fs.link!(source.ino, fs.root, bytes("target"), { expected: target.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(text(await readFuseFile(fs, "/target"))).toBe("concurrent");
    await fs.forget(source.ino, 1); await fs.forget(target.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay hardlinks retain admitted source and parent while the caller forgets", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/dir");
  await writeFuseFile(upper, "/dir/source", bytes("source"));
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const link = upper.link!;
  upper.link = async (...args) => { enter(); await ready; return link(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    expect(typeof fs.link).toBe("function");
    const parent = await fs.lookup(fs.root, bytes("dir")), source = await fs.lookup(parent.ino, bytes("source"));
    const pending = fs.link!(source.ino, parent.ino, bytes("linked"));
    await entered; await fs.forget(source.ino, 1); await fs.forget(parent.ino, 1); release();
    const linked = await pending;
    expect(text(await readFuseFile(fs, "/dir/linked"))).toBe("source");
    await fs.forget(linked.ino, 1);
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay anonymous hardlinks retain their confinement boundary", async () => {
  const base = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const upper = createMountFuseFileSystem([{ path: "/", core: base, readOnly: false }, { path: "/sandbox", core: mounted, readOnly: false }]);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("sandbox"));
    const file = await fs.createAnonymous!(parent.ino, 0o600);
    expect(file.boundary).toBe(parent.ino);
    await fs.forget(parent.ino, 1);
    await expect(fs.getattr(parent.ino)).resolves.toMatchObject({ type: "directory" });
    await expect(fs.link!(file.ino, fs.root, bytes("escaped"))).rejects.toMatchObject({ code: "EXDEV" });
    const named = await fs.link!(file.ino, parent.ino, bytes("named"));
    expect(named.boundary).toBe(parent.ino);
    await fs.forget(named.ino, 1); await fs.forget(file.ino, 1); await fs.release(file.ino, file.fh);
    await expect(fs.getattr(parent.ino)).rejects.toMatchObject({ code: "EBADF" });
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); await base.destroy(); await mounted.destroy(); }
});

test("overlay cannot resurrect an unlinked lower inode through copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const original = await fs.lookup(fs.root, bytes("file"));
    await fs.unlink!(fs.root, bytes("file"));
    await writeFuseFile(fs, "/file", bytes("replacement"));
    await fs.unlink!(fs.root, bytes("file"));
    await expect(readFuseFile(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.open(original.ino, { access: "write" })).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFuseFile(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(text(await readFuseFile(lower, "/file"))).toBe("original");
    await fs.forget(original.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test.each(["unlink", "rename", "rmdir", "cleanup"])("overlay %s does not hide later lower entries when no lower name existed", async operation => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    if (operation === "rmdir" || operation === "cleanup") {
      const entry = await fs.mkdir!(fs.root, bytes("source"), 0o755, { ownCleanup: true });
      if (operation === "cleanup") await entry.cleanup!.remove();
      else { await fs.rmdir!(fs.root, bytes("source")); await entry.cleanup!.close(); }
      await fs.forget(entry.ino, 1);
    } else {
      await writeFuseFile(fs, "/source", bytes("upper"));
      if (operation === "rename") await renameFusePath(fs, "/source", "/target");
      else await fs.unlink!(fs.root, bytes("source"));
    }
    await writeFuseFile(lower, "/source", bytes("later"));
    expect(text(await readFuseFile(fs, "/source"))).toBe("later");
    if (operation === "rename") expect(text(await readFuseFile(fs, "/target"))).toBe("upper");
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay rename does not require read access to an upper-only subtree", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/source");
  await mkdirFusePath(upper, "/source/private");
  await writeFuseFile(upper, "/source/private/kept", bytes("retained"));
  await setattrFusePath(upper, "/source/private", { mode: 0 });
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await renameFusePath(fs, "/source", "/target");
    await expect(statFusePath(fs, "/source")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await statFusePath(fs, "/target/private")).mode! & 0o777).toBe(0);
    await setattrFusePath(upper, "/target/private", { mode: 0o700 });
    expect(text(await readFuseFile(fs, "/target/private/kept"))).toBe("retained");
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test.each([false, true])("overlay rename guards lower destination children with an upper directory=%s", async merged => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/source");
  await writeFuseFile(upper, "/source/kept", bytes("source"));
  await mkdirFusePath(lower, "/target");
  if (merged) await mkdirFusePath(upper, "/target");
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const commit = upper.rename!;
  upper.rename = async (...args) => {
    await writeFuseFile(lower, "/target/concurrent", bytes("new child"));
    return commit(...args);
  };
  try {
    await expect(renameFusePath(fs, "/source", "/target")).rejects.toMatchObject({ code: "EAGAIN" });
    expect(text(await readFuseFile(fs, "/source/kept"))).toBe("source");
    expect(text(await readFuseFile(fs, "/target/concurrent"))).toBe("new child");
    await expect(statFusePath(fs, "/target/kept")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test.each(["unlink", "rename", "rmdir"] as const)("overlay %s guards absent lower names at the upper commit", async operation => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  if (operation === "rmdir") await mkdirFusePath(upper, "/source");
  else await writeFuseFile(upper, "/source", bytes("upper"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  if (operation === "rename") {
    const commit = upper.rename!;
    upper.rename = async (...args) => {
      await writeFuseFile(lower, "/source", bytes("raced"));
      return commit(...args);
    };
  } else {
    const commit = upper[operation]!;
    upper[operation] = async (...args) => {
      await writeFuseFile(lower, "/source", bytes("raced"));
      return commit(...args);
    };
  }
  try {
    const pending = operation === "rename" ? fs.rename!(fs.root, bytes("source"), fs.root, bytes("target"))
      : fs[operation]!(fs.root, bytes("source"));
    await expect(pending).rejects.toMatchObject({ code: "EAGAIN" });
    if (operation === "rmdir") expect((await statFusePath(upper, "/source")).type).toBe("directory");
    else expect(text(await readFuseFile(upper, "/source"))).toBe("upper");
    await expect(statFusePath(upper, "/target")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay owned cleanup guards lower absence at the backing commit", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/source");
  const prepare = upper.prepareTreeCleanup!;
  upper.prepareTreeCleanup = async (...args) => {
    const cleanup = await prepare(...args);
    return { ...cleanup, async remove(options) {
      await writeFuseFile(lower, "/source", bytes("raced"));
      await cleanup.remove(options);
    } };
  };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const entry = await fs.lookup(fs.root, bytes("source"));
  try {
    const cleanup = await fs.prepareTreeCleanup!(fs.root, bytes("source"), entry.ino);
    await expect(cleanup.remove()).rejects.toMatchObject({ code: "EAGAIN" });
    expect((await statFusePath(upper, "/source")).type).toBe("directory");
  } finally { await fs.forget(entry.ino, 1); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay retires an exact file whiteout after its lower binding disappears", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await fs.unlink!(fs.root, bytes("file"));
    await writeFuseFile(fs, "/file", bytes("upper"));
    await lower.unlink!(lower.root, bytes("file"));
    await fs.unlink!(fs.root, bytes("file"));
    await writeFuseFile(lower, "/file", bytes("later"));
    expect(text(await readFuseFile(fs, "/file"))).toBe("later");
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay retires a moved directory opacity marker after upper-only removal", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/source");
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await mkdirFusePath(fs, "/private");
    await renameFusePath(fs, "/source", "/private/moved");
    await removeFusePath(fs, "/private/moved", { recursive: true });
    await mkdirFusePath(lower, "/private/moved", { recursive: true });
    await writeFuseFile(lower, "/private/moved/later", bytes("visible"));
    expect(text(await readFuseFile(fs, "/private/moved/later"))).toBe("visible");
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay keeps removed children hidden when a directory moves into an upper-only parent", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/a/dir", { recursive: true });
  await writeFuseFile(lower, "/a/dir/removed", bytes("lower"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const held = await resolveFusePath(fs, "/a/dir");
  try {
    await removeFusePath(fs, "/a/dir/removed");
    await mkdirFusePath(fs, "/b");
    await renameFusePath(fs, "/a/dir", "/b/dir");
    expect(await readFuseDirectory(fs, "/b/dir")).toEqual([]);
    await expect(readFuseFile(fs, "/b/dir/removed")).rejects.toMatchObject({ code: "ENOENT" });
    expect(text(await readFuseFile(lower, "/a/dir/removed"))).toBe("lower");
  } finally { await held.forget(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay bounds retained whiteouts before removal and permits reuse", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const component = bytes("d".repeat(250));
  let lowerParent = lower.root, upperParent = upper.root;
  for (let index = 0; index < 100; index++) {
    const directory = await lower.mkdir!(lowerParent, component, 0o755);
    if (lowerParent !== lower.root) await lower.forget(lowerParent, 1);
    lowerParent = directory.ino;
    const upperDirectory = await upper.mkdir!(upperParent, component, 0o755);
    if (upperParent !== upper.root) await upper.forget(upperParent, 1);
    upperParent = upperDirectory.ino;
  }
  for (let index = 0; index < 700; index++) {
    const file = await lower.create!(lowerParent, bytes(`file${index}`), { flag: "wx" });
    await lower.release(file.ino, file.fh); await lower.forget(file.ino, 1);
  }
  const protectedFile = await upper.create!(upperParent, bytes("protected"), { flag: "wx" });
  await upper.release(protectedFile.ino, protectedFile.fh); await upper.forget(protectedFile.ino, 1);
  const protectedLower = await lower.create!(lowerParent, bytes("protected"), { flag: "wx" });
  await lower.release(protectedLower.ino, protectedLower.fh); await lower.forget(protectedLower.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  let parent = fs.root;
  try {
    for (let index = 0; index < 100; index++) {
      const directory = await fs.lookup(parent, component);
      if (parent !== fs.root) await fs.forget(parent, 1);
      parent = directory.ino;
    }
    let refused = -1;
    for (let index = 0; index < 700; index++) {
      try { await fs.unlink!(parent, bytes(`file${index}`)); }
      catch (error) { expect(error).toMatchObject({ code: "ENOSPC" }); refused = index; break; }
    }
    expect(refused).toBe(611);
    const survivor = await fs.lookup(parent, bytes(`file${refused}`));
    await fs.forget(survivor.ino, 1);
    await expect(fs.unlink!(parent, bytes("protected"))).rejects.toMatchObject({ code: "ENOSPC" });
    const protectedEntry = await upper.lookup(upperParent, bytes("protected"));
    await upper.forget(protectedEntry.ino, 1);
    const transient = await fs.create!(parent, bytes("transient"), { flag: "wx" });
    await fs.release(transient.ino, transient.fh); await fs.forget(transient.ino, 1);
    await fs.unlink!(parent, bytes("transient"));
    for (const name of ["temp0000", "temp0001", "temp0002"]) {
      const file = await fs.create!(parent, bytes(name), { flag: "wx" });
      await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
      await fs.rename!(parent, bytes(name), parent, bytes("finalout"));
    }
    await fs.unlink!(parent, bytes("finalout"));
    const replacement = await fs.create!(parent, bytes("file0"), { flag: "w" });
    await fs.release(replacement.ino, replacement.fh); await fs.forget(replacement.ino, 1);
    await fs.unlink!(parent, bytes("file0"));
    await expect(fs.lookup(parent, bytes("file0"))).rejects.toMatchObject({ code: "ENOENT" });
    const privateDirectory = await fs.mkdir!(parent, bytes("upper-only"), 0o755);
    for (const name of ["unlink", "rename", "cleanup"]) {
      const file = await fs.create!(privateDirectory.ino, bytes(name), { flag: "wx", ownCleanup: name === "cleanup" });
      await fs.release(file.ino, file.fh);
      if (name === "cleanup") {
        await file.cleanup!.remove();
      } else {
        if (name === "rename") await fs.rename!(privateDirectory.ino, bytes(name), privateDirectory.ino, bytes("renamed"));
        await fs.unlink!(privateDirectory.ino, bytes(name === "rename" ? "renamed" : name));
      }
      await fs.forget(file.ino, 1);
    }
    const empty = await fs.mkdir!(privateDirectory.ino, bytes("empty"), 0o755);
    await fs.rmdir!(privateDirectory.ino, bytes("empty"));
    await fs.forget(empty.ino, 1);
    await fs.forget(privateDirectory.ino, 1);
    await fs.forget(parent, 1);
  } finally { await fs.destroy(); await lower.forget(lowerParent, 1); await upper.forget(upperParent, 1); await lower.destroy(); await upper.destroy(); }
});

test.each(["rmdir", "cleanup"])("overlay %s reclaims child markers after the lower directory disappears", async operation => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/directory");
  await writeFuseFile(lower, "/directory/child", bytes("original"));
  await mkdirFusePath(upper, "/directory");
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const directory = await fs.lookup(fs.root, bytes("directory"));
  try {
    await fs.unlink!(directory.ino, bytes("child"));
    await removeFusePath(lower, "/directory", { recursive: true });
    if (operation === "rmdir") await fs.rmdir!(fs.root, bytes("directory"));
    else await (await fs.prepareTreeCleanup!(fs.root, bytes("directory"), directory.ino)).remove();
    await mkdirFusePath(lower, "/directory");
    await writeFuseFile(lower, "/directory/child", bytes("later"));
    expect(text(await readFuseFile(fs, "/directory/child"))).toBe("later");
  } finally { await fs.forget(directory.ino, 1); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test.each(["rmdir", "cleanup", "rename"])("overlay %s reclaims child whiteout budget before committing a directory marker", async operation => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const component = bytes("d".repeat(250));
  let lowerParent = lower.root, lowerGrand = lower.root;
  for (let index = 0; index < 100; index++) {
    const entry = await lower.mkdir!(lowerParent, component, 0o755);
    if (index === 99) lowerGrand = lowerParent;
    else if (lowerParent !== lower.root) await lower.forget(lowerParent, 1);
    lowerParent = entry.ino;
  }
  for (let index = 0; index < 611; index++) {
    const file = await lower.create!(lowerParent, bytes(String(index).padStart(8, "0")), { flag: "wx" });
    await lower.release(file.ino, file.fh); await lower.forget(file.ino, 1);
  }
  const sibling = await lower.create!(lowerGrand, bytes("sibling"), { flag: "wx" });
  await lower.release(sibling.ino, sibling.fh); await lower.forget(sibling.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  let parent = fs.root, grand = fs.root;
  try {
    for (let index = 0; index < 100; index++) {
      const entry = await fs.lookup(parent, component);
      if (index === 99) grand = parent;
      else if (parent !== fs.root) await fs.forget(parent, 1);
      parent = entry.ino;
    }
    for (let index = 0; index < 611; index++) await fs.unlink!(parent, bytes(String(index).padStart(8, "0")));
    if (operation === "rmdir") await fs.rmdir!(grand, component);
    if (operation === "cleanup") {
      const cleanup = await fs.prepareTreeCleanup!(grand, component, parent);
      await cleanup.remove();
    }
    if (operation === "rename") await fs.rename!(grand, component, fs.root, bytes("moved"));
    await expect(fs.lookup(grand, component)).rejects.toMatchObject({ code: "ENOENT" });
    await fs.unlink!(grand, bytes("sibling"));
    const replacement = await fs.mkdir!(grand, component, 0o755);
    const dh = await fs.opendir(replacement.ino);
    expect((await fs.readdir(replacement.ino, dh, 0n, 1)).entries).toEqual([]);
    await fs.releasedir(replacement.ino, dh); await fs.forget(replacement.ino, 1);
    const original = await lower.lookup(lowerParent, bytes("00000000"));
    await lower.forget(original.ino, 1);
    await fs.forget(parent, 1); await fs.forget(grand, 1);
  } finally {
    await fs.destroy(); await lower.forget(lowerParent, 1); await lower.forget(lowerGrand, 1);
    await lower.destroy(); await upper.destroy();
  }
});

test("followed overlay symlinks confirm their owning layer's complete operand", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    for (const layer of [lower, upper]) {
        await mkdirFusePath(layer, "/dir");
        await writeFuseFile(layer, "/dir/shared", bytes("shared"));
    }
    await writeFuseFile(lower, "/dir/lower", bytes("lower"));
    await symlinkFusePath(upper, "dir", "/link");
    await symlinkFusePath(upper, "absent", "/dangling");
    await symlinkFusePath(upper, "/dir/shared", "/dir/absolute");
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
        const memory = createMemoryFuseFileSystem();
        const mounted = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mount", core: fs, readOnly: false }]);
        const devices = createDeviceFuseFileSystem(mounted);
        const view = createReadOnlyFuseFileSystem(devices);
        try {
            assert.equal(text(await readFuseFile(view, "/mount/link/shared")), "shared");
            await assert.rejects(readFuseFile(view, "/mount/link/lower"), { code: "ENOENT" });
        } finally { await view.destroy(); await devices.destroy(); await mounted.destroy(); await memory.destroy(); }
        const directory = await resolveFusePath(fs, "/dir");
        try { assert.equal(text(await readFuseFile(rootFuseFileSystem(fs, directory), "/absolute")), "shared"); }
        finally { await directory.forget(); }
        assert.equal(await readlinkFusePath(fs, "/dangling"), "absent");
        assert.equal(text(await readFuseFile(fs, "/link/shared")), "shared");
        await assert.rejects(readFuseFile(fs, "/link/lower"), { code: "ENOENT", syscall: "realpath" });
        const target = await resolveFusePublicationTarget(fs, "/link/new", { followFinal: false });
        try { assert.equal(target.entry, undefined); assert.equal(text(target.canonicalPath.bytes()), "/dir/new"); }
        finally { await target.forget(); }
    } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});
