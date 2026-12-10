import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, resolveFusePath, FsError, type FuseDirectoryPage } from "@poe-code/safe-fs/core";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createDeviceFuseFileSystem, type FuseDescriptorSource } from "../src/fs/devices/fuse.js";
const bytes = (s: string) => new TextEncoder().encode(s);
const kinds = ["scope", "readonly", "quota", "devices"] as const;
async function fixture(kind: typeof kinds[number]) {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dev/fd", { recursive: true });
    for (let i = 0; i < 70; i++)
        await writeFuseFile(memory, "/file" + i, bytes("x"));
    const raw = memory, read = raw.readdir.bind(raw), probe = vi.spyOn(raw, "readdir").mockImplementation((ino, dh, offset, maximum, options) => maximum === 0 ? Promise.resolve({ entries: [], eof: false }) : read(ino, dh, offset, maximum, options));
    const core = kind === "scope" ? scopeFuseFileSystem(memory, () => { }, new AbortController().signal) :
        kind === "readonly" ? createReadOnlyFuseFileSystem(memory) : kind === "quota" ? createQuotaFuseFileSystem((memory), { maxBytes: 100 }) : createDeviceFuseFileSystem(raw);
    onTestFinished(async () => { await core.destroy(); await raw.destroy(); });
    return { memory, raw, core, probe };
}
for (const kind of kinds)
    describe(kind, () => {
        it("validates zero-entry reads without changing the next page or end state", async () => {
            const { core, probe } = await fixture(kind), dh = await core.opendir(core.root);
            const first = await core.readdir(core.root, dh, 0n, 1), offset = first.entries[0]!.nextOffset;
            probe.mockClear();
            expect(await core.readdir(core.root, dh, offset, 0)).toEqual({ entries: [], eof: false });
            expect(probe).toHaveBeenCalledOnce();
            expect(probe.mock.calls[0]![1]).toBeDefined();
            expect(probe.mock.calls[0]![3]).toBe(0);
            const page = await core.readdir(core.root, dh, offset, 1);
            expect(page.entries).toHaveLength(1);
            expect(page.entries[0]!.nextOffset).not.toBe(offset);
            const rest = await core.readdir(core.root, dh, page.entries[0]!.nextOffset, 100);
            expect(rest.eof).toBe(true);
            const end = rest.entries.at(-1)!.nextOffset;
            expect(await core.readdir(core.root, dh, end, 0)).toEqual({ entries: [], eof: false });
            expect(await core.readdir(core.root, dh, end, 1)).toEqual({ entries: [], eof: true });
        });
        it("preserves backing authority errors and rejects unknown or closed handles", async () => {
            const { core, probe } = await fixture(kind), dh = await core.opendir(core.root);
            const first = await core.readdir(core.root, dh, 0n, 1), offset = first.entries[0]!.nextOffset;
            probe.mockRejectedValueOnce(new FsError("EACCES"));
            await expect(core.readdir(core.root, dh, offset, 0)).rejects.toMatchObject({ code: "EACCES" });
            await core.releasedir(core.root, dh);
            probe.mockClear();
            await expect(core.readdir(core.root, dh, offset, 0)).rejects.toMatchObject({ code: "EBADF" });
            expect(probe).not.toHaveBeenCalled();
        });
        it("drains an admitted zero-entry validation before releasing the directory", async () => {
            const { core, raw, probe } = await fixture(kind), dh = await core.opendir(core.root), release = vi.spyOn(raw, "releasedir");
            let enter!: () => void, resume!: () => void;
            const entered = new Promise<void>(r => enter = r), gate = new Promise<void>(r => resume = r);
            probe.mockImplementationOnce(async () => { enter(); await gate; return { entries: [], eof: false }; });
            const reading = core.readdir(core.root, dh, 0n, 0);
            await Promise.race([entered, reading]);
            try {
                const closing = core.releasedir(core.root, dh);
                expect(release).not.toHaveBeenCalled();
                resume();
                await reading;
                await closing;
                expect(release).toHaveBeenCalledOnce();
            }
            finally {
                resume();
            }
        });
        it.each([{ entries: [], eof: true }, { entries: [{ name: bytes("x"), type: "file", nextOffset: 1n }], eof: false }, { entries: [], eof: "false" }])("rejects non-validation lower zero replies: %s", async (malformed) => {
            const { core, probe } = await fixture(kind), dh = await core.opendir(core.root);
            probe.mockResolvedValueOnce(malformed as FuseDirectoryPage);
            await expect(core.readdir(core.root, dh, 0n, 0)).rejects.toMatchObject({ code: "EIO" });
        });
    });
it("does not reset a scoped sequential cookie cycle detector during validation-only seeks", async () => {
    const { core, probe } = await fixture("scope"), dh = await core.opendir(core.root);
    probe.mockImplementation(async (_ino, _dh, o, max) => max === 0 ? { entries: [], eof: false } : { entries: [{ name: bytes("x"), type: "file", nextOffset: o === 5n ? 9n : 5n }], eof: false });
    await expect((async () => {
        let o = 0n;
        for (let i = 0; i < 10; i++) {
            o = (await core.readdir(core.root, dh, o, 1)).entries[0]!.nextOffset;
            await core.readdir(core.root, dh, 0n, 0);
        }
    })()).rejects.toMatchObject({ code: "EIO" });
});
it("probes synthetic-only pages using validation-only lower reads", async () => {
    const { core, probe } = await fixture("devices"), dev = await resolveFusePath(core, "/dev"), dh = await core.opendir(dev.ino);
    probe.mockClear();
    expect((await core.readdir(dev.ino, dh, 0n, 1)).entries[0]!.name).toEqual(bytes("null"));
    expect(probe).toHaveBeenCalledOnce();
    expect(probe.mock.calls[0]![2]).toBe(0n);
    expect(probe.mock.calls[0]![3]).toBe(0);
    probe.mockRejectedValueOnce(new FsError("EACCES"));
    await expect(core.readdir(dev.ino, dh, 1n, 0)).rejects.toMatchObject({ code: "EACCES" });
});
it("validates issued device ordinals after checkpoint eviction without replay reads or issuing cookies", async () => {
    const { core, probe } = await fixture("devices"), dh = await core.opendir(core.root);
    await expect(core.readdir(core.root, dh, 1n, 0)).rejects.toMatchObject({ code: "EINVAL" });
    let offset = 0n;
    for (let i = 0; i < 60; i++)
        offset = (await core.readdir(core.root, dh, offset, 1)).entries[0]!.nextOffset;
    probe.mockClear();
    expect(await core.readdir(core.root, dh, 1n, 0)).toEqual({ entries: [], eof: false });
    expect(probe).toHaveBeenCalledOnce();
    expect(probe.mock.calls[0]!.slice(2, 4)).toEqual([0n, 0]);
    await expect(core.readdir(core.root, dh, offset + 1n, 0)).rejects.toMatchObject({ code: "EINVAL" });
    expect((await core.readdir(core.root, dh, offset, 1)).entries).toHaveLength(1);
});
it("validates saved descriptor anchors without advancing their live iterator", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dev/fd", { recursive: true });
    const raw = memory, read = raw.readdir.bind(raw);
    vi.spyOn(raw, "readdir").mockImplementation((ino, dh, o, max, options) => max === 0 ? Promise.resolve({ entries: [], eof: false }) : read(ino, dh, o, max, options));
    const source = (): FuseDescriptorSource => ({ identity: {}, async getattr() { return { type: "character", size: 0n }; }, async access() { }, async open() { return { async getattr() { return { type: "character", size: 0n }; }, async read() { return new Uint8Array(); }, async release() { } }; } });
    const table = new Map([[0, source()], [2, source()], [4, source()]]), core = createDeviceFuseFileSystem(raw, table);
    try {
        const dir = await resolveFusePath(core, "/dev/fd"), dh = await core.opendir(dir.ino), first = await core.readdir(dir.ino, dh, 0n, 1);
        expect(await core.readdir(dir.ino, dh, first.entries[0]!.nextOffset, 0)).toEqual({ entries: [], eof: false });
        expect((await core.readdir(dir.ino, dh, first.entries[0]!.nextOffset, 1)).entries[0]!.name).toEqual(bytes("2"));
        table.set(2, source());
        await expect(core.readdir(dir.ino, dh, 2n, 0)).rejects.toMatchObject({ code: "EAGAIN" });
    }
    finally {
        await core.destroy();
        await raw.destroy();
    }
});
it.each(["/dev", "/dev/fd"])("keeps fully virtual directories independent of lower-root read permission: %s", async (path) => {
    const memory = createMemoryFuseFileSystem(), raw = memory, open = vi.spyOn(raw, "opendir").mockRejectedValue(new FsError("EACCES"));
    const reads = vi.spyOn(raw, "readdir").mockRejectedValue(new FsError("EACCES")), core = createDeviceFuseFileSystem(raw, path === "/dev/fd" ? new Map() : undefined);
    try {
        const entry = await resolveFusePath(core, path), dh = await core.opendir(entry.ino);
        expect(await core.readdir(entry.ino, dh, 0n, 0)).toEqual({ entries: [], eof: false });
        expect((await core.readdir(entry.ino, dh, 0n, 1)).entries.length).toBe(path === "/dev" ? 1 : 0);
        expect(open).not.toHaveBeenCalled();
        expect(reads).not.toHaveBeenCalled();
    }
    finally {
        await core.destroy();
        await raw.destroy();
    }
});
