import { mkdirFusePath, renameFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath, readFuseDirectory, readFuseFile, openFuseFile } from "../src/fs/fuse-runtime.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import type { FuseDirectoryPage, FuseInode } from "../src/contracts/fuse.js";
import { createDeviceFuseFileSystem, type FuseDescriptorSource } from "../src/fs/devices/fuse.js";

it("cancelled descriptor-source acquisition discards its unpublished image", async () => {
    const controller = new AbortController(), reason = new Error("cancelled acquisition");
    let discard: boolean | undefined;
    const descriptor: FuseDescriptorSource = {
        identity: {}, async getattr() { return { type: "file", size: 0n }; }, async access() {},
        async open() {
            controller.abort(reason);
            return { getattr: descriptor.getattr, async read() { return new Uint8Array(); }, async release(options) { discard = options?.discard; } };
        },
    };
    const backing = createMemoryFuseFileSystem();
    const fs = createDeviceFuseFileSystem(backing, new Map([[3, descriptor]]));
    onTestFinished(async () => { await fs.destroy(); await backing.destroy(); });
    await expect(openFuseFile(fs, "/dev/fd/3", { flag: "r", signal: controller.signal })).rejects.toBe(reason);
    expect(discard).toBe(true);
});
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
async function fixture(descriptors?: {
    get(fd: number): FuseDescriptorSource | undefined;
    keys(): Iterable<number>;
}) {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dev/fd", { recursive: true });
    for (const path of ["/plain", "/dev/null", "/dev/other", "/dev/fd/ghost"])
        await writeFuseFile(memory, path, bytes("x"));
    const backing = memory, core = createDeviceFuseFileSystem(backing, descriptors);
    onTestFinished(async () => { await core.destroy(); await backing.destroy(); });
    return { memory, backing, core };
}
it("merges bounded root and device pages without duplicate shadowed children", async () => {
    const { core } = await fixture();
    expect((await readFuseDirectory(core, "/")).map(e => text(e.name))).toEqual(["dev", "plain"]);
    expect((await readFuseDirectory(core, "/dev")).map(e => text(e.name))).toEqual(["null", "zero", "random", "urandom", "fd", "other"]);
    const entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    const a = await core.readdir(entry.ino, dh, 0n, 2), b = await core.readdir(entry.ino, dh, a.entries[1]!.nextOffset, 2);
    expect(a.entries).toHaveLength(2);
    expect(b.entries).toHaveLength(2);
    expect(await core.readdir(entry.ino, dh, 0n, 2)).toEqual(a);
    expect(await core.readdir(entry.ino, dh, a.entries[1]!.nextOffset, 2)).toEqual(b);
    await core.releasedir(entry.ino, dh);
    await entry.forget();
});
it.each(["directory", "symlink"])("lists null and backing siblings through Mount with a %s dev entry", async (kind) => {
    const memory = createMemoryFuseFileSystem(), checkout = createMemoryFuseFileSystem();
    const path = kind === "directory" ? "/dev" : "/devices";
    await mkdirFusePath(memory, path);
    await writeFuseFile(memory, `${path}/null`, bytes("historical bytes"));
    await writeFuseFile(memory, `${path}/regular`, bytes("sibling"));
    if (kind === "symlink")
        await symlinkFusePath(memory, "devices", "/dev");
    const mount = createMountFuseFileSystem([
        { path: "/", core: memory, readOnly: false },
        { path: "/checkout", core: checkout, readOnly: false },
    ]);
    const core = createDeviceFuseFileSystem(mount, undefined, "null");
    onTestFinished(async () => { await core.destroy(); await mount.destroy(); await memory.destroy(); await checkout.destroy(); });
    expect(await readFuseFile(core, "/dev/null")).toEqual(new Uint8Array());
    expect(await readFuseFile(core, "/dev/regular")).toEqual(bytes("sibling"));
    const entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    await entry.forget();
    expect(await core.readdir(entry.ino, dh, 0n, 0)).toEqual({ entries: [], eof: false });
    const first = await core.readdir(entry.ino, dh, 0n, 1);
    expect(first.entries).toEqual([{ name: bytes("null"), type: "character", nextOffset: 1n }]);
    expect(first.eof).toBe(false);
    const second = await core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1);
    expect(second.entries).toEqual([{ name: bytes("regular"), type: "file", nextOffset: 2n }]);
    expect(await core.readdir(entry.ino, dh, second.entries[0]!.nextOffset, 1)).toEqual({ entries: [], eof: true });
    expect(await core.readdir(entry.ino, dh, 0n, 1)).toEqual(first);
    expect(await core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1)).toEqual(second);
    expect((await core.readdir(entry.ino, dh, 0n, 10)).entries).toEqual([...first.entries, ...second.entries]);
    await core.releasedir(entry.ino, dh);
});

it("retains lower directory authority through rename and forget", async () => {
    const { core, memory } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    await entry.forget();
    await renameFusePath(memory, "/dev", "/old");
    await mkdirFusePath(memory, "/dev");
    await writeFuseFile(memory, "/dev/wrong", bytes("wrong"));
    const names = (await core.readdir(entry.ino, dh, 0n, 20)).entries.map(e => text(e.name));
    expect(names).toContain("other");
    expect(names).not.toContain("wrong");
});
it("keeps synthetic listings when the lower dev directory is absent", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory, core = createDeviceFuseFileSystem(backing);
    try {
        expect((await readFuseDirectory(core, "/dev")).map(e => text(e.name))).toEqual(["null", "zero", "random", "urandom"]);
    }
    finally {
        await core.destroy();
        await backing.destroy();
    }
});
it("owns directory handles and drains a pending page before close", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(r => enter = r), gate = new Promise<void>(r => resume = r);
    const read = backing.readdir.bind(backing), release = vi.spyOn(backing, "releasedir");
    vi.spyOn(backing, "readdir").mockImplementationOnce(async (...args) => { enter(); await gate; return read(...args); });
    const pending = core.readdir(entry.ino, dh, 0n, 20);
    await entered;
    const closing = core.releasedir(entry.ino, dh);
    expect(release).not.toHaveBeenCalled();
    await expect(core.readdir(entry.ino, dh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    resume();
    expect((await pending).entries.length).toBeGreaterThan(0);
    await closing;
    expect(release).toHaveBeenCalledOnce();
    await expect(core.releasedir(entry.ino, dh)).rejects.toMatchObject({ code: "EBADF" });
});
it("does not own the backing and rejects directory calls after destroy", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino), destroy = vi.spyOn(backing, "destroy");
    const closing = core.destroy();
    expect(core.destroy()).toBe(closing);
    await closing;
    expect(destroy).not.toHaveBeenCalled();
    const signal = AbortSignal.abort(false);
    await expect(core.opendir(entry.ino, { signal })).rejects.toMatchObject({ code: "EBADF" });
    await expect(core.readdir(entry.ino, dh, 0n, 1, { signal })).rejects.toMatchObject({ code: "EBADF" });
    await expect(core.releasedir(entry.ino, dh)).rejects.toMatchObject({ code: "EBADF" });
});
function source(type: "file" | "character" = "character"): FuseDescriptorSource { return { identity: {}, async getattr() { return { type, size: 0n }; }, async access() { }, async open() { return { async getattr() { return { type, size: 0n }; }, async read() { return new Uint8Array(); }, async release() { } }; } }; }
it("lists live sparse descriptors, skips closed entries and invalidates replaced cursor identities", async () => {
    const table = new Map([[0, source()], [7, source("file")], [99, source()]]);
    const { core } = await fixture(table);
    expect((await readFuseDirectory(core, "/dev")).map(e => text(e.name))).toEqual(["fd", "stdin", "null", "other"]);
    const entry = await resolveFusePath(core, "/dev/fd"), dh = await core.opendir(entry.ino);
    const first = await core.readdir(entry.ino, dh, 0n, 1);
    expect(first.entries.map(e => text(e.name))).toEqual(["0"]);
    table.delete(7);
    table.set(100, source("file"));
    const next = await core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 10);
    expect(next.entries.map(e => text(e.name))).toEqual(["99", "100", "ghost"]);
    table.set(0, source());
    await expect(core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1)).rejects.toMatchObject({ code: "EAGAIN" });
    expect((await core.readdir(entry.ino, dh, 0n, 1)).entries.map(e => text(e.name))).toEqual(["0"]);
});
it("enumerates without creating child inode lookup references", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    const lookup = vi.spyOn(backing, "lookup");
    await core.readdir(entry.ino, dh, 0n, 20);
    expect(lookup).not.toHaveBeenCalled();
});
it("qualifies synthetic entries in the borrowed root domain", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/plain", bytes("x"));
    await symlinkFusePath(memory, "/plain", "/alias");
    await symlinkFusePath(memory, "/dev/null", "/escape");
    const raw = memory, backing = { ...raw, async lookup(...args: Parameters<typeof raw.lookup>) { return { ...await raw.lookup(...args), boundary: raw.root }; } };
    const core = createDeviceFuseFileSystem(backing);
    try {
        const entry = await core.lookup(core.root, bytes("plain"));
        expect(entry.boundary).toBe(core.root);
        await core.forget(entry.ino, 1);
        expect(await readFuseFile(core, "/alias")).toEqual(bytes("x"));
        expect(await readFuseFile(core, "/escape", { maxBytes: 1 })).toEqual(new Uint8Array());
    }
    finally {
        await core.destroy();
        await raw.destroy();
    }
});
it("retires canceled lower directory acquisition once without destroying the parent", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev");
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>(r => enter = r), gate = new Promise<void>(r => resume = r);
    const open = backing.opendir.bind(backing), release = vi.spyOn(backing, "releasedir"), destroy = vi.spyOn(backing, "destroy");
    vi.spyOn(backing, "opendir").mockImplementationOnce(async (...args) => { const dh = await open(...args); enter(); await gate; return dh; });
    const control = new AbortController(), reason = new Error("cancel open");
    const pending = core.opendir(entry.ino, { signal: control.signal }), failed = expect(pending).rejects.toBe(reason);
    await entered;
    control.abort(reason);
    const closing = core.destroy();
    resume();
    await failed;
    await closing;
    expect(release).toHaveBeenCalledOnce();
    expect(destroy).not.toHaveBeenCalled();
});
it("snapshots page options and bytes while retaining full unsigned backing cookies", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    let reads = 0;
    const signal = new AbortController().signal, options = Object.create({ get signal() { reads++; return signal; } });
    const scratch = bytes("visible");
    vi.spyOn(backing, "readdir").mockImplementation(async (_ino, _dh, offset, maximum) => maximum === 0 ? { entries: [], eof: false } : offset === 0n
        ? { entries: [{ name: scratch, type: "file", nextOffset: 0xffffffffffffffffn }], eof: false } : { entries: [], eof: true });
    const page = await core.readdir(entry.ino, dh, 0n, 10, options);
    scratch.fill(0);
    expect(reads).toBe(1);
    expect(text(page.entries.at(-1)!.name)).toBe("visible");
    expect(page.eof).toBe(false);
    expect(await core.readdir(entry.ino, dh, page.entries.at(-1)!.nextOffset, 10)).toEqual({ entries: [], eof: true });
    expect(vi.mocked(backing.readdir).mock.calls.some(([, , offset]) => offset === 0xffffffffffffffffn)).toBe(true);
});
it("does not replay a caller-requested failed directory release at destroy", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    const failure = new Error("release failed"), release = backing.releasedir.bind(backing);
    const calls = vi.spyOn(backing, "releasedir").mockImplementationOnce(async (...args) => { await release(...args); throw failure; });
    await expect(core.releasedir(entry.ino, dh)).rejects.toBe(failure);
    await core.destroy();
    expect(calls).toHaveBeenCalledOnce();
});
it("skips a descriptor closed while its metadata is pending", async () => {
    const table = new Map([[8, source()], [9, source()]]), { core } = await fixture(table);
    const stale = table.get(8)!;
    stale.getattr = async () => { table.delete(8); throw Object.assign(new Error("closed"), { code: "EBADF" }); };
    expect((await readFuseDirectory(core, "/dev/fd")).map(e => text(e.name))).toEqual(["9", "ghost"]);
});
it("keeps root-domain device symlinks through Mount while retaining narrower mount boundaries", async () => {
    const memory = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dev");
    await symlinkFusePath(memory, "/dev/null", "/n");
    await symlinkFusePath(memory, "null", "/dev/rel");
    await symlinkFusePath(memory, "/mnt/file", "/cross");
    await writeFuseFile(nested, "/file", bytes("nested"));
    await symlinkFusePath(nested, "file", "/same");
    await symlinkFusePath(nested, "../dev/null", "/escape");
    const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mnt", core: nested, readOnly: false }]);
    const core = createDeviceFuseFileSystem(mount);
    try {
        for (const path of ["/n", "/dev/rel"]) {
            const entry = await resolveFusePath(core, path);
            expect(entry.boundary).toBe(core.root);
            await entry.forget();
            expect(await readFuseFile(core, path, { maxBytes: 1 })).toEqual(new Uint8Array());
        }
        expect(await readFuseFile(core, "/mnt/same")).toEqual(bytes("nested"));
        for (const path of ["/cross", "/mnt/escape"])
            await expect(readFuseFile(core, path, { maxBytes: 1 })).rejects.toMatchObject({ code: "EACCES" });
    }
    finally {
        await core.destroy();
        await mount.destroy();
        await memory.destroy();
        await nested.destroy();
    }
});

it.each(["forget", "destroy"])("retains each backing device-directory symlink parent until %s", async (release) => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dev");
    await symlinkFusePath(memory, "null", "/dev/rel");
    const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]);
    const core = createDeviceFuseFileSystem(mount);
    onTestFinished(async () => { await core.destroy(); await mount.destroy(); await memory.destroy(); });
    const references = new Map<FuseInode, number>();
    const lookup = mount.lookup.bind(mount), forget = mount.forget.bind(mount);
    vi.spyOn(mount, "lookup").mockImplementation(async (...args) => {
        const entry = await lookup(...args);
        references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
        return entry;
    });
    vi.spyOn(mount, "forget").mockImplementation(async (ino, count) => {
        references.set(ino, (references.get(ino) ?? 0) - count);
        await forget(ino, count);
    });
    const directory = await core.lookup(core.root, bytes("dev"));
    const first = await core.lookup(directory.ino, bytes("rel"));
    const repeated = await core.lookup(directory.ino, bytes("rel"));
    expect(await core.sameInode!(first.ino, repeated.ino)).toBe(true);
    const oldParent = await mount.lookup(mount.root, bytes("dev"));
    await mount.forget(oldParent.ino, 1);
    await renameFusePath(memory, "/dev", "/old");
    await mkdirFusePath(memory, "/dev");
    await writeFuseFile(memory, "/dev/regular", bytes("replacement"));
    await symlinkFusePath(memory, "regular", "/dev/rel");
    const currentDirectory = await core.lookup(core.root, bytes("dev"));
    const current = await core.lookup(currentDirectory.ino, bytes("rel"));
    const retained = await core.lookup(directory.ino, bytes("rel"));
    expect(await core.sameInode!(first.ino, retained.ino)).toBe(true);
    await core.forget(retained.ino, 1);
    const newParent = await mount.lookup(mount.root, bytes("dev"));
    await mount.forget(newParent.ino, 1);
    expect(await core.sameInode!(first.ino, current.ino)).toBe(false);
    expect(await readFuseFile(core, "/dev/rel")).toEqual(bytes("replacement"));
    const confirm = vi.spyOn(mount, "confirmFollow");
    for (const [entry, parent, target, held] of [[first, oldParent, "null", directory], [repeated, oldParent, "null", directory], [current, newParent, "regular", currentDirectory]] as const) {
        await core.confirmFollow!({
            root: core.root, link: { parent: held.ino, name: bytes("rel"), ino: entry.ino },
            operand: bytes("/dev/rel"), canonical: bytes(`/dev/${target}`),
            confined: true, followFinal: true, allowMissing: false,
        });
        expect(confirm.mock.lastCall![0].link.parent).toBe(parent.ino);
        expect(await mount.getattr(parent.ino)).toMatchObject({ type: "directory" });
    }
    await core.forget(directory.ino, 1);
    await core.forget(currentDirectory.ino, 1);
    if (release === "forget")
        for (const entry of [first, repeated, current]) await core.forget(entry.ino, 1);
    await core.destroy();
    expect([...references.values()].every(count => count === 0)).toBe(true);
    for (const parent of [oldParent, newParent])
        await expect(mount.getattr(parent.ino)).rejects.toMatchObject({ code: "EBADF" });
});

it.each(["forget", "destroy"])("retains each symlink-backed synthetic-directory parent until %s", async (release) => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/devices");
    await symlinkFusePath(memory, "/devices", "/dev");
    await symlinkFusePath(memory, "null", "/devices/rel");
    const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]);
    const core = createDeviceFuseFileSystem(mount);
    onTestFinished(async () => { await core.destroy(); await mount.destroy(); await memory.destroy(); });
    const references = new Map<FuseInode, number>();
    const lookup = mount.lookup.bind(mount), forget = mount.forget.bind(mount);
    vi.spyOn(mount, "lookup").mockImplementation(async (...args) => {
        const entry = await lookup(...args);
        references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
        return entry;
    });
    vi.spyOn(mount, "forget").mockImplementation(async (ino, count) => {
        references.set(ino, (references.get(ino) ?? 0) - count);
        await forget(ino, count);
    });
    const directory = await core.lookup(core.root, bytes("dev"));
    const first = await core.lookup(directory.ino, bytes("rel"));
    const repeated = await core.lookup(directory.ino, bytes("rel"));
    expect(await core.sameInode!(first.ino, repeated.ino)).toBe(true);
    const oldParent = await mount.lookup(mount.root, bytes("devices"));
    await mount.forget(oldParent.ino, 1);
    await renameFusePath(memory, "/devices", "/old");
    await mkdirFusePath(memory, "/devices");
    await writeFuseFile(memory, "/devices/regular", bytes("replacement"));
    await symlinkFusePath(memory, "regular", "/devices/rel");
    const current = await core.lookup(directory.ino, bytes("rel"));
    const newParent = await mount.lookup(mount.root, bytes("devices"));
    await mount.forget(newParent.ino, 1);
    expect(await core.sameInode!(first.ino, current.ino)).toBe(false);
    expect(await readFuseFile(core, "/dev/rel")).toEqual(bytes("replacement"));
    const confirm = vi.spyOn(mount, "confirmFollow");
    for (const [entry, parent, target] of [[first, oldParent, "null"], [repeated, oldParent, "null"], [current, newParent, "regular"]] as const) {
        await core.confirmFollow!({
            root: core.root, link: { parent: directory.ino, name: bytes("rel"), ino: entry.ino },
            operand: bytes("/dev/rel"), canonical: bytes(`/dev/${target}`),
            confined: true, followFinal: true, allowMissing: false,
        });
        expect(confirm.mock.lastCall![0].link.parent).toBe(parent.ino);
        expect(await mount.getattr(parent.ino)).toMatchObject({ type: "directory" });
    }
    await core.forget(directory.ino, 1);
    if (release === "forget")
        for (const entry of [first, repeated, current]) await core.forget(entry.ino, 1);
    await core.destroy();
    expect([...references.values()].every(count => count === 0)).toBe(true);
    for (const parent of [oldParent, newParent])
        await expect(mount.getattr(parent.ino)).rejects.toMatchObject({ code: "EBADF" });
});

it("does not widen a backing dev mount into the synthetic root domain", async () => {
    const memory = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
    await symlinkFusePath(nested, "null", "/rel");
    const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/dev", core: nested, readOnly: false }]);
    const core = createDeviceFuseFileSystem(mount);
    try {
        await expect(readFuseFile(core, "/dev/rel", { maxBytes: 1 })).rejects.toMatchObject({ code: "EACCES" });
    }
    finally {
        await core.destroy();
        await mount.destroy();
        await memory.destroy();
        await nested.destroy();
    }
});
it.each([null, undefined, 42, { name: bytes("bad"), type: "unknown", nextOffset: 1n }])("rejects a malformed lower directory entry as EIO: %s", async (malformed) => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    vi.spyOn(backing, "readdir").mockResolvedValue({ entries: [malformed], eof: true } as unknown as FuseDirectoryPage);
    await expect(core.readdir(entry.ino, dh, 0n, 20)).rejects.toMatchObject({ code: "EIO" });
});
it("detects a raw backing cookie cycle across successive view pages", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    const read = vi.spyOn(backing, "readdir").mockImplementation(async (_ino, _dh, offset, maximum) => maximum === 0 ? { entries: [], eof: false } : ({ entries: [{ name: bytes("visible"), type: "file", nextOffset: offset === 2n ? 3n : 2n }], eof: false }));
    await expect((async () => {
        let offset = 0n;
        for (let i = 0; i < 20; i++) {
            const page = await core.readdir(entry.ino, dh, offset, 1);
            offset = page.entries[0]!.nextOffset;
        }
    })()).rejects.toMatchObject({ code: "EIO" });
    expect(read.mock.calls.some(([, , offset, maximum]) => offset === 3n && maximum > 0)).toBe(true);
});
it("revisits evicted view cookies with unchanged results across page bounds and high-bit raw cookies", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino), base = 0x8000000000000000n;
    let revoked = false;
    const read = vi.spyOn(backing, "readdir").mockImplementation(async (_ino, _dh, offset, maximum) => {
        if (revoked)
            throw Object.assign(new Error("grant revoked"), { code: "EACCES" });
        if (maximum === 0)
            return { entries: [], eof: false };
        const start = offset === 0n ? 0 : Number(offset - base), end = Math.min(300, start + maximum);
        return { entries: Array.from({ length: end - start }, (_, i) => ({ name: bytes(`file-${start + i}`), type: "file" as const, nextOffset: base + BigInt(start + i + 1) })), eof: end === 300 };
    });
    const first = await core.readdir(entry.ino, dh, 0n, 6), saved = first.entries[4]!.nextOffset;
    const expected = await core.readdir(entry.ino, dh, saved, 3);
    let offset = expected.entries.at(-1)!.nextOffset;
    for (let i = 0; i < 50; i++) {
        const page = await core.readdir(entry.ino, dh, offset, 2);
        offset = page.entries.at(-1)!.nextOffset;
    }
    expect(await core.readdir(entry.ino, dh, saved, 3)).toEqual(expected);
    const one = await core.readdir(entry.ino, dh, saved, 1);
    expect(one.entries[0]).toEqual(expected.entries[0]);
    expect((await core.readdir(entry.ino, dh, one.entries[0]!.nextOffset, 2)).entries).toEqual(expected.entries.slice(1));
    expect(read.mock.calls.some(([, , raw]) => raw >= base)).toBe(true);
    revoked = true;
    await expect(core.readdir(entry.ino, dh, saved, 1)).rejects.toMatchObject({ code: "EACCES" });
});
it("rejects an evicted ordinal beyond a shortened live directory", async () => {
    const { core, backing } = await fixture(), entry = await resolveFusePath(core, "/dev"), dh = await core.opendir(entry.ino);
    let count = 100;
    vi.spyOn(backing, "readdir").mockImplementation(async (_ino, _dh, offset, maximum) => {
        if (maximum === 0)
            return { entries: [], eof: false };
        const start = Number(offset), end = Math.min(count, start + maximum);
        return { entries: Array.from({ length: Math.max(0, end - start) }, (_, i) => ({ name: bytes(`file-${start + i}`), type: "file" as const, nextOffset: BigInt(start + i + 1) })), eof: end >= count };
    });
    let offset = 0n, saved = 0n;
    for (let i = 0; i < 60; i++) {
        const page = await core.readdir(entry.ino, dh, offset, 1);
        offset = page.entries[0]!.nextOffset;
        if (i === 10)
            saved = offset;
    }
    count = 0;
    await expect(core.readdir(entry.ino, dh, saved, 1)).rejects.toMatchObject({ code: "EAGAIN" });
});
it.each([false, true])("checks current backing page authority before publishing a synthetic-only page (descriptors %s)", async (descriptorView) => {
    const table = new Map([[0, source()], [1, source()]]), { core, backing } = await fixture(descriptorView ? table : undefined);
    const entry = await resolveFusePath(core, descriptorView ? "/dev/fd" : "/dev"), dh = await core.opendir(entry.ino);
    const first = await core.readdir(entry.ino, dh, 0n, 1);
    vi.spyOn(backing, "readdir").mockRejectedValue(Object.assign(new Error("revoked"), { code: "EACCES" }));
    await expect(core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1)).rejects.toMatchObject({ code: "EACCES" });
});
it.each(["failure", "cancel"])("reconstructs a descriptor cursor after metadata %s consumed its iterator", async (mode) => {
    const table = new Map([[0, source()], [1, source()], [2, source()]]), { core } = await fixture(table);
    const entry = await resolveFusePath(core, "/dev/fd"), dh = await core.opendir(entry.ino), first = await core.readdir(entry.ino, dh, 0n, 1);
    const control = new AbortController(), failure = new Error("metadata interrupted"), original = table.get(1)!.getattr;
    vi.spyOn(table.get(1)!, "getattr").mockImplementationOnce(async (options) => {
        if (mode === "failure")
            throw failure;
        control.abort(failure);
        return original(options);
    });
    await expect(core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1, { signal: control.signal })).rejects.toBe(failure);
    expect((await core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1)).entries.map(e => text(e.name))).toEqual(["1"]);
});
it("replays evicted descriptor cursors without copying the live descriptor table", async () => {
    const table = new Map(Array.from({ length: 100 }, (_, fd) => [fd, source()])), { core } = await fixture(table), keys = vi.spyOn(table, "keys");
    const entry = await resolveFusePath(core, "/dev/fd"), dh = await core.opendir(entry.ino);
    let offset = 0n, saved = 0n;
    for (let i = 0; i < 60; i++) {
        const page = await core.readdir(entry.ino, dh, offset, 1);
        offset = page.entries[0]!.nextOffset;
        if (i === 10)
            saved = offset;
    }
    expect(keys).toHaveBeenCalledOnce();
    expect((await core.readdir(entry.ino, dh, saved, 2)).entries.map(e => text(e.name))).toEqual(["11", "12"]);
    expect(keys).toHaveBeenCalledTimes(2);
});
it("restarts an empty descriptor directory at zero using the live table", async () => {
    const memory = createMemoryFuseFileSystem(), table = new Map<number, FuseDescriptorSource>(), core = createDeviceFuseFileSystem(memory, table);
    try {
        const entry = await resolveFusePath(core, "/dev/fd"), dh = await core.opendir(entry.ino);
        expect(await core.readdir(entry.ino, dh, 0n, 1)).toEqual({ entries: [], eof: true });
        table.set(4, source());
        expect((await core.readdir(entry.ino, dh, 0n, 1)).entries.map(e => text(e.name))).toEqual(["4"]);
    }
    finally {
        await core.destroy();
        await memory.destroy();
    }
});
it("serializes same-offset descriptor reads without consuming each other's suffix", async () => {
    const table = new Map([[0, source()], [1, source()], [2, source()]]), { core } = await fixture(table);
    const entry = await resolveFusePath(core, "/dev/fd"), dh = await core.opendir(entry.ino), first = await core.readdir(entry.ino, dh, 0n, 1);
    const [a, b] = await Promise.all([core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1), core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 1)]);
    expect(a).toEqual(b);
    expect(a.entries.map(e => text(e.name))).toEqual(["1"]);
});
it("keeps a lower mount boundary while its qualified child remains retained", async () => {
    const memory = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
    await writeFuseFile(nested, "/child", bytes("x"));
    const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mnt", core: nested, readOnly: false }]), core = createDeviceFuseFileSystem(mount);
    try {
        const mnt = await core.lookup(core.root, bytes("mnt")), child = await core.lookup(mnt.ino, bytes("child"));
        expect(child.boundary).toBe(mnt.ino);
        await core.forget(mnt.ino, 1);
        expect((await core.getattr(child.boundary!)).type).toBe("directory");
        const other = await core.lookup(child.boundary!, bytes("child"));
        await core.forget(other.ino, 1);
        await core.forget(child.ino, 1);
        await expect(core.getattr(child.boundary!)).rejects.toMatchObject({ code: "EBADF" });
    }
    finally {
        await core.destroy();
        await mount.destroy();
        await memory.destroy();
        await nested.destroy();
    }
});
it.each(["/dev", "/dev/fd"])("keeps synthetic directories over a backing file at %s", async (path) => {
    const memory = createMemoryFuseFileSystem();
    if (path === "/dev/fd")
        await mkdirFusePath(memory, "/dev");
    await writeFuseFile(memory, path, bytes("x"));
    const raw = memory, core = createDeviceFuseFileSystem(raw, new Map());
    try {
        expect((await readFuseDirectory(core, "/dev")).map(e => text(e.name))).toContain("fd");
        expect(await readFuseDirectory(core, "/dev/fd")).toEqual([]);
        await expect(resolveFusePath(core, "/dev/missing")).rejects.toMatchObject({ code: "ENOENT" });
        await expect(resolveFusePath(core, "/dev/fd/missing")).rejects.toMatchObject({ code: "ENOENT" });
    }
    finally {
        await core.destroy();
        await raw.destroy();
    }
});
it("preserves backend component lengths through listing and lookup", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/short", bytes("x"));
    const raw = memory, name = bytes("é".repeat(254));
    const backing = { ...raw, async readdir(...args: Parameters<typeof raw.readdir>) { const page = await raw.readdir(...args); return { ...page, entries: page.entries.map(e => ({ ...e, name })) }; },
        lookup(parent: Parameters<typeof raw.lookup>[0], input: Uint8Array, options?: Parameters<typeof raw.lookup>[2]) { expect(input).toEqual(name); return raw.lookup(parent, bytes("short"), options); } };
    const core = createDeviceFuseFileSystem(backing);
    try {
        const page = await readFuseDirectory(core, "/");
        expect(page.some(e => e.name.length === 508)).toBe(true);
        const entry = await core.lookup(core.root, name);
        expect(entry.attr.type).toBe("file");
    }
    finally {
        await core.destroy();
        await raw.destroy();
    }
});
it.each(["file", "directory"] as const)("retains borrowed boundary through a %s handle and pending operation during close", async (kind) => {
    const memory = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
    await writeFuseFile(nested, "/child", bytes("x"));
    await mkdirFusePath(nested, "/dir");
    const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mnt", core: nested, readOnly: false }]);
    const core = createDeviceFuseFileSystem(mount);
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
