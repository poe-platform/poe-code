import { setattrFusePath } from '../src/fs/fuse-path-mutations.js';
import { readFuseDirectory } from "../src/fs/fuse-runtime.js";
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
const bytes = (text: string) => new TextEncoder().encode(text);
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} anonymous files have independent retained ownership and no namespace entry`, async () => {
        const fs = createMemoryFuseFileSystem({ maxFileBytes: 8, maxBytes: 8 });
        const backing = fs;
        const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : wrapper === "devices" ? createDeviceFuseFileSystem(backing) : backing;
        const file = await core.createAnonymous!(core.root, 0o600);
        assert.equal(file.attr.nlink, 0n);
        assert.equal(file.creation, "created");
        assert.equal(file.attr.mode! & 0o777, 0o600);
        assert.deepEqual(await readFuseDirectory(fs, "/"), []);
        assert.equal(await core.write!(file.ino, file.fh, 0n, bytes("retained")), 8);
        await assert.rejects(core.append!(file.ino, file.fh, bytes("!")), { code: "EFBIG" });
        await core.forget(file.ino, 1);
        assert.deepEqual(await core.read(file.ino, file.fh, 0n, 8), bytes("retained"));
        await core.release(file.ino, file.fh);
        await assert.rejects(core.getattr(file.ino), { code: "EBADF" });
        const next = await core.createAnonymous!(core.root, 0o600);
        await core.write!(next.ino, next.fh, 0n, bytes("reclaimed".slice(0, 8)));
        await core.destroy();
        if (core !== backing) {
            await writeFuseFile(fs, "/visible", bytes("released"));
            await backing.destroy();
        }
    });
}
test("anonymous creation enforces directory authority, modes and cancellation", async () => {
    const fs = createMemoryFuseFileSystem();
    const core = fs;
    const file = await core.createAnonymous!(core.root, 0o600);
    await assert.rejects(core.createAnonymous!(file.ino, 0o600), { code: "ENOTDIR" });
    await assert.rejects(core.createAnonymous!(core.root, -1), { code: "EINVAL" });
    const reason = new Error("cancelled");
    await assert.rejects(core.createAnonymous!(core.root, 0o600, { signal: AbortSignal.abort(reason) }), error => error === reason);
    await setattrFusePath(fs, "/", { mode: 0o555 });
    await assert.rejects(core.createAnonymous!(core.root, 0o600), { code: "EACCES" });
    await core.destroy();
});
test("readonly views reject anonymous storage", async () => {
    const fs = createMemoryFuseFileSystem();
    const readonly = createReadOnlyFuseFileSystem(fs);
    await assert.rejects(readonly.createAnonymous!(readonly.root, 0o600), { code: "EROFS" });
    await readonly.destroy();
    const mount = createMountFuseFileSystem([{ path: "/", core: fs, readOnly: true }]);
    await assert.rejects(mount.createAnonymous!(mount.root, 0o600), { code: "EROFS" });
    await mount.destroy();
    await fs.destroy();
});
test("anonymous files charge and release metadata independently from lookup and handle lifetimes", async () => {
    const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 2 });
    const core = fs;
    const file = await core.createAnonymous!(core.root, 0o600);
    await assert.rejects(core.createAnonymous!(core.root, 0o600), { code: "ENOSPC" });
    await core.release(file.ino, file.fh);
    await assert.rejects(core.createAnonymous!(core.root, 0o600), { code: "ENOSPC" });
    await core.forget(file.ino, 1);
    const next = await core.createAnonymous!(core.root, 0o600);
    await core.forget(next.ino, 1);
    await assert.rejects(core.createAnonymous!(core.root, 0o600), { code: "ENOSPC" });
    await core.release(next.ino, next.fh);
    await core.createAnonymous!(core.root, 0o600);
    await core.destroy();
});
test("anonymous storage on a mounted subtree stays inside its retained domain", async () => {
    const outer = createMemoryFuseFileSystem(), inner = createMemoryFuseFileSystem({ maxFileBytes: 2 });
    const core = createMountFuseFileSystem([
        { path: "/", core: outer, readOnly: false },
        { path: "/scratch", core: inner, readOnly: false },
    ]);
    const directory = await core.lookup(core.root, bytes("scratch"));
    const file = await core.createAnonymous!(directory.ino, 0o600);
    assert.equal(file.boundary, directory.ino);
    await assert.rejects(core.write!(file.ino, file.fh, 0n, bytes("abc")), { code: "EFBIG" });
    assert.deepEqual(await readFuseDirectory(outer, "/"), []);
    assert.deepEqual(await readFuseDirectory(inner, "/"), []);
    await core.destroy();
    await outer.destroy();
    await inner.destroy();
});
for (const wrapper of ["scope", "mount", "devices"] as const) {
    test(`${wrapper} destruction drains late anonymous acquisition and retires both ownerships`, async () => {
        const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 2 });
        const backing = fs;
        const create = backing.createAnonymous!.bind(backing);
        let acquired!: () => void, resume!: () => void;
        const ready = new Promise<void>(resolve => { acquired = resolve; });
        const gate = new Promise<void>(resolve => { resume = resolve; });
        vi.spyOn(backing, "createAnonymous").mockImplementationOnce(async (...args) => {
            const entry = await create(...args);
            acquired();
            await gate;
            return entry;
        });
        const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        const acquisition = core.createAnonymous!(core.root, 0o600);
        await ready;
        let settled = false;
        const destruction = core.destroy().then(() => { settled = true; });
        await Promise.resolve();
        assert.equal(settled, false);
        resume();
        if (wrapper === "scope")
            await assert.rejects(acquisition, { code: "EBADF" });
        else
            await acquisition;
        await destruction;
        await assert.rejects(core.createAnonymous!(core.root, 0o600), { code: "EBADF" });
        await backing.createAnonymous!(backing.root, 0o600);
        await backing.destroy();
    });
}
