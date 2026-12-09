import { mkdirFusePath, renameFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath, readFuseDirectory } from "../src/fs/fuse-runtime.js";
import type { FuseDirectoryPage, FuseFileSystem } from "../src/contracts/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const policies = [
    { name: "scope", wrap: (fs: FuseFileSystem) => scopeFuseFileSystem(fs, () => { }, new AbortController().signal) },
    { name: "readonly", wrap: (fs: FuseFileSystem) => createReadOnlyFuseFileSystem(fs) },
    { name: "quota", wrap: (fs: FuseFileSystem) => createQuotaFuseFileSystem((fs), { maxBytes: 1 }) },
];
for (const { name, wrap } of policies)
    describe(name, () => {
        async function fixture(cleanupError?: unknown) {
            const memory = createMemoryFuseFileSystem();
            await mkdirFusePath(memory, "/dir");
            await writeFuseFile(memory, "/dir/a", bytes("x"));
            const backing = memory, core = wrap(memory) as FuseFileSystem;
            onTestFinished(async () => {
                try {
                    if (cleanupError === undefined)
                        await core.destroy();
                    else
                        await expect(core.destroy()).rejects.toBe(cleanupError);
                }
                finally {
                    await backing.destroy();
                }
            });
            return { memory, backing, core };
        }
        it("owns independent directory pins after forget and rename", async () => {
            const { memory, core } = await fixture(), entry = await resolveFusePath(core, "/dir");
            const dh = await core.opendir(entry.ino);
            await entry.forget();
            await renameFusePath(memory, "/dir", "/moved");
            const page = await core.readdir(entry.ino, dh, 0n, 1);
            expect(page.entries.map(e => new TextDecoder().decode(e.name))).toEqual(["a"]);
            expect((await core.getattr(entry.ino)).type).toBe("directory");
            await core.releasedir(entry.ino, dh);
            await expect(core.readdir(entry.ino, dh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
        });
        it("keeps directory ownership between sibling views and parent", async () => {
            const { memory, backing, core } = await fixture(), other = wrap(memory) as FuseFileSystem;
            onTestFinished(() => other.destroy());
            const a = await resolveFusePath(core, "/dir"), b = await resolveFusePath(other, "/dir");
            const dh = await other.opendir(b.ino), destroy = vi.spyOn(backing, "destroy");
            await expect(core.releasedir(a.ino, dh)).rejects.toMatchObject({ code: "EBADF" });
            await core.destroy();
            expect(destroy).not.toHaveBeenCalled();
            expect((await other.readdir(b.ino, dh, 0n, 1)).entries).toHaveLength(1);
        });
        it("drains admitted directory reads before release and rejects duplicate close", async () => {
            const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dir"), dh = await core.opendir(entry.ino);
            let resume!: () => void, enter!: () => void;
            const gate = new Promise<void>(r => resume = r), entered = new Promise<void>(r => enter = r);
            const readdir = backing.readdir.bind(backing), release = vi.spyOn(backing, "releasedir");
            vi.spyOn(backing, "readdir").mockImplementationOnce(async (...args) => { enter(); await gate; return readdir(...args); });
            const pending = core.readdir(entry.ino, dh, 0n, 1);
            await entered;
            const closing = core.releasedir(entry.ino, dh);
            expect(release).not.toHaveBeenCalled();
            await expect(core.releasedir(entry.ino, dh)).rejects.toMatchObject({ code: "EBADF" });
            await expect(core.readdir(entry.ino, dh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
            resume();
            expect((await pending).entries).toHaveLength(1);
            await closing;
            expect(release).toHaveBeenCalledOnce();
        });
        it("snapshots options once including inherited signal", async () => {
            const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dir");
            let gets = 0;
            const signal = new AbortController().signal;
            const options = Object.create({ get signal() { gets++; return signal; } });
            const open = vi.spyOn(backing, "opendir");
            const dh = await core.opendir(entry.ino, options);
            expect(gets).toBe(1);
            expect(open.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
            await core.releasedir(entry.ino, dh);
        });
        it("retires a late canceled directory acquisition before destroy completes", async () => {
            const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dir");
            let resume!: () => void, enter!: () => void;
            const gate = new Promise<void>(r => resume = r), entered = new Promise<void>(r => enter = r);
            const opendir = backing.opendir.bind(backing), release = vi.spyOn(backing, "releasedir");
            vi.spyOn(backing, "opendir").mockImplementationOnce(async (...args) => { const dh = await opendir(...args); enter(); await gate; return dh; });
            const controller = new AbortController(), reason = new Error("cancel directory");
            const pending = core.opendir(entry.ino, { signal: controller.signal }), failed = expect(pending).rejects.toBe(reason);
            await entered;
            controller.abort(reason);
            const closing = core.destroy();
            expect(core.destroy()).toBe(closing);
            await expect(core.opendir(entry.ino, { signal: controller.signal })).rejects.toMatchObject({ code: "EBADF" });
            resume();
            await failed;
            await closing;
            expect(release).toHaveBeenCalledOnce();
        });
        it("forwards opaque u64 cookies and owns returned names", async () => {
            const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dir"), dh = await core.opendir(entry.ino);
            const name = bytes("borrowed");
            vi.spyOn(backing, "readdir").mockResolvedValue({ entries: [{ name, type: "file", nextOffset: 0xffffffffffffffffn }], eof: true });
            const page = await core.readdir(entry.ino, dh, 0xfffffffffffffffen, 1);
            name.fill(0);
            expect(page.entries[0]?.name).toEqual(bytes("borrowed"));
        });
        it("does not retry directory cleanup failure delivered to the caller", async () => {
            const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dir"), dh = await core.opendir(entry.ino);
            const failure = new Error("release failed"), release = backing.releasedir.bind(backing);
            const calls = vi.spyOn(backing, "releasedir").mockImplementationOnce(async (...args) => { await release(...args); throw failure; });
            await expect(core.releasedir(entry.ino, dh)).rejects.toBe(failure);
            await core.destroy();
            expect(calls).toHaveBeenCalledOnce();
        });
        it("preserves cancellation while reporting suppressed acquisition cleanup failure at destroy", async () => {
            const control = new AbortController(), reason = new Error("cancelled"), cleanup = new Error("cleanup failed");
            const { core, backing } = await fixture(cleanup), entry = await resolveFusePath(core, "/dir");
            const open = backing.opendir.bind(backing), release = backing.releasedir.bind(backing);
            vi.spyOn(backing, "opendir").mockImplementationOnce(async (...args) => { const dh = await open(...args); control.abort(reason); return dh; });
            const calls = vi.spyOn(backing, "releasedir").mockImplementationOnce(async (...args) => { await release(...args); throw cleanup; });
            await expect(core.opendir(entry.ino, { signal: control.signal })).rejects.toBe(reason);
            await expect(core.destroy()).rejects.toBe(cleanup);
            expect(calls).toHaveBeenCalledOnce();
            const closing = core.destroy();
            expect(core.destroy()).toBe(closing);
            await expect(closing).rejects.toBe(cleanup);
        });
        it.each([null, undefined, {}, { entries: null, eof: true }, { entries: { length: 0 }, eof: true }])("rejects malformed lower directory pages as EIO: %s", async (malformed) => {
            const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dir"), dh = await core.opendir(entry.ino);
            vi.spyOn(backing, "readdir").mockResolvedValue(malformed as unknown as FuseDirectoryPage);
            await expect(core.readdir(entry.ino, dh, 0n, 1)).rejects.toMatchObject({ code: "EIO" });
        });
        it("lists through bounded runtime without legacy calls", async () => {
            const { core, memory } = await fixture();
            expect("readFile" in memory).toBe(false);
            expect((await readFuseDirectory(core, "/dir", { maxEntries: 1 })).map(e => new TextDecoder().decode(e.name))).toEqual(["a"]);
        });
    });
for (const { name, wrap } of policies)
    describe(name + " reviewed boundaries and pages", () => {
        it("keeps a borrowed mount boundary usable until its last child entry is forgotten", async () => {
            const memory = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
            await writeFuseFile(nested, "/child", bytes("x"));
            const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mnt", core: nested, readOnly: false }]);
            const facade = mount as FuseFileSystem, core = wrap(facade) as FuseFileSystem;
            try {
                const mnt = await core.lookup(core.root, bytes("mnt")), a = await core.lookup(mnt.ino, bytes("child")), b = await core.lookup(mnt.ino, bytes("child"));
                expect(a.boundary).toBe(mnt.ino);
                await core.forget(mnt.ino, 1);
                expect((await core.getattr(a.boundary!)).type).toBe("directory");
                await core.forget(a.ino, 1);
                expect((await core.getattr(b.boundary!)).type).toBe("directory");
                const again = await core.lookup(b.boundary!, bytes("child"));
                await core.forget(again.ino, 1);
                await core.forget(b.ino, 1);
                await expect(core.getattr(b.boundary!)).rejects.toMatchObject({ code: "EBADF" });
            }
            finally {
                await core.destroy();
                await mount.destroy();
                await memory.destroy();
                await nested.destroy();
            }
        });
        const valid = { name: bytes("x"), type: "file", nextOffset: 1n };
        it.each([
            null, { entries: [], eof: "yes" }, { entries: [], eof: false }, { entries: [null], eof: true },
            ...["abc", [97, 98], 3, bytes(""), bytes("a/b"), bytes(".."), new Uint8Array([0])].map(name => ({ entries: [{ ...valid, name }], eof: true })),
            ...["block", undefined].map(type => ({ entries: [{ ...valid, type }], eof: true })),
            ...[0n, 1, -1n, 2n ** 64n].map(nextOffset => ({ entries: [{ ...valid, nextOffset }], eof: true })),
        ])("rejects malformed raw pages without laundering values: %s", async (malformed) => {
            const memory = createMemoryFuseFileSystem(), raw = memory, core = wrap(memory) as FuseFileSystem;
            try {
                const dh = await core.opendir(core.root);
                vi.spyOn(raw, "readdir").mockResolvedValue(malformed as unknown as FuseDirectoryPage);
                await expect(core.readdir(core.root, dh, 0n, 4)).rejects.toMatchObject({ code: "EIO" });
            }
            finally {
                await core.destroy();
                await raw.destroy();
            }
        });
        it("bounds raw cookie cycles across sequential pages and resets on explicit seek", async () => {
            const memory = createMemoryFuseFileSystem(), raw = memory, core = wrap(memory) as FuseFileSystem;
            try {
                const dh = await core.opendir(core.root);
                vi.spyOn(raw, "readdir").mockImplementation(async (_ino, _dh, o) => ({ entries: [{ name: bytes("x"), type: "file", nextOffset: o % 1000n + 1n }], eof: false }));
                let offset = 0n;
                await expect((async () => {
                    for (let i = 0; i < 3000; i++)
                        offset = (await core.readdir(core.root, dh, offset, 1)).entries[0]!.nextOffset;
                })()).rejects.toMatchObject({ code: "EIO" });
                expect((await core.readdir(core.root, dh, 0n, 1)).entries[0]!.nextOffset).toBe(1n);
            }
            finally {
                await core.destroy();
                await raw.destroy();
            }
        });
    });
for (const { name, wrap } of policies)
    describe(name + " handle boundary", () => {
        it.each(["file", "directory"] as const)("retains borrowed boundary through a %s handle and pending operation during close", async (kind) => {
            const memory = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
            await writeFuseFile(nested, "/child", bytes("x"));
            await mkdirFusePath(nested, "/dir");
            const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mnt", core: nested, readOnly: false }]);
            const core = wrap(mount as FuseFileSystem) as FuseFileSystem;
            try {
                const mnt = await core.lookup(core.root, bytes("mnt")), entry = await core.lookup(mnt.ino, bytes(kind === "file" ? "child" : "dir"));
                const handle = kind === "file" ? await core.open(entry.ino) : await core.opendir(entry.ino);
                await core.forget(entry.ino, 1);
                await core.forget(mnt.ino, 1);
                expect((await core.getattr(entry.boundary!)).type).toBe("directory");
                let enter!: () => void, resume!: () => void;
                const entered = new Promise<void>(r => enter = r), gate = new Promise<void>(r => resume = r);
                const raw = nested;
                if (kind === "file") {
                    const read = raw.read.bind(raw);
                    vi.spyOn(raw, "read").mockImplementationOnce(async (...args) => { enter(); await gate; return read(...args); });
                }
                else {
                    const read = raw.readdir.bind(raw);
                    vi.spyOn(raw, "readdir").mockImplementationOnce(async (...args) => { enter(); await gate; return read(...args); });
                }
                const reading = kind === "file" ? core.read(entry.ino, handle as Parameters<typeof core.read>[1], 0n, 1) : core.readdir(entry.ino, handle as Parameters<typeof core.readdir>[1], 0n, 1);
                await entered;
                const closing = kind === "file" ? core.release(entry.ino, handle as Parameters<typeof core.release>[1]) : core.releasedir(entry.ino, handle as Parameters<typeof core.releasedir>[1]);
                expect((await core.getattr(entry.boundary!)).type).toBe("directory");
                resume();
                await reading;
                await closing;
                await expect(core.getattr(entry.boundary!)).rejects.toMatchObject({ code: "EBADF" });
            }
            finally {
                await core.destroy();
                await mount.destroy();
                await memory.destroy();
                await nested.destroy();
            }
        });
    });
