import { removeFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import type { FuseFileSystem, FuseOpenOptions } from "../src/contracts/fuse.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile } from "../src/fs/fuse-runtime.js";
const encode = (value: string) => new TextEncoder().encode(value);
it("composes quota reads over a readonly filesystem without adding mutation controls", async () => {
    const memory = createMemoryFuseFileSystem();
    const readonly = createReadOnlyFuseFileSystem(memory);
    const quota = createQuotaFuseFileSystem(readonly, { maxBytes: 3 });
    onTestFinished(async () => { await quota.destroy(); await readonly.destroy(); await memory.destroy(); });
    await writeFuseFile(memory, "/value", encode("abc"));
    expect(await readFuseFile(quota, "/value")).toEqual(encode("abc"));
    const entry = await quota.lookup(quota.root, encode("value"));
    await expect(quota.open(entry.ino, { access: "write" })).rejects.toMatchObject({ code: "EROFS" });
    await quota.forget(entry.ino, 1);
});
const policies = [
    { name: "readonly", code: "EROFS", wrap: (fs: FuseFileSystem) => createReadOnlyFuseFileSystem(fs) },
    { name: "quota", code: "ENOTSUP", wrap: (fs: FuseFileSystem) => createQuotaFuseFileSystem((fs), { maxBytes: 3 }) }
];
for (const { name, code, wrap } of policies)
    describe(name, () => {
        async function fixture() {
            const memory = createMemoryFuseFileSystem();
            await writeFuseFile(memory, "/value", encode("abc"));
            const backing = memory;
            const view = wrap(memory);
            const core = view;
            onTestFinished(async () => { await core?.destroy(); await backing.destroy(); });
            return { memory, backing, view, core };
        }
        it("supports retained native reads at full storage quota", async () => {
            const { memory, backing, view, core } = await fixture();
            expect(core).toBeDefined();
            expect(core).not.toBe(backing);
            expect(view).toBe(core);
            const scan = vi.spyOn(memory, "readdir");
            expect(await readFuseFile(core, "/value")).toEqual(encode("abc"));
            expect(scan).not.toHaveBeenCalled();
            const entry = await core.lookup(core.root, encode("value"));
            const fh = await core.open(entry.ino);
            await removeFusePath(memory, "/value");
            await core.forget(entry.ino, 1);
            expect(await core.read(entry.ino, fh, 0n, 3)).toEqual(encode("abc"));
            await core.release(entry.ino, fh);
        });
        if (name === "readonly")
            it.each([
                { access: "write" }, { access: "readwrite" }, { truncate: true }, { append: true },
                { creation: "ifMissing" }, { create: true }, { flag: "w" }, { mode: 0o666 }
            ])("rejects non-read open settings before backend effects: %j", async (settings) => {
                const { core, backing, memory } = await fixture();
                const entry = await core.lookup(core.root, encode("value"));
                const open = vi.spyOn(backing, "open");
                await expect(core.open(entry.ino, settings as FuseOpenOptions)).rejects.toMatchObject({ code });
                expect(open).not.toHaveBeenCalled();
                expect(await readFuseFile(memory, "/value")).toEqual(encode("abc"));
            });
        if (name === "quota")
            it.each(["write", "readwrite"] as const)("admits %s handles while enforcing quota before growth", async (access) => {
                const { core, backing, memory } = await fixture();
                const entry = await core.lookup(core.root, encode("value"));
                const fh = await core.open(entry.ino, { access });
                const write = vi.spyOn(backing, "write");
                await expect(core.write!(entry.ino, fh, 3n, encode("d"))).rejects.toMatchObject({ code: "ENOSPC" });
                expect(write).not.toHaveBeenCalled();
                expect(await readFuseFile(memory, "/value")).toEqual(encode("abc"));
                await core.write!(entry.ino, fh, 0n, encode("xyz"));
                expect(await readFuseFile(memory, "/value")).toEqual(encode("xyz"));
                await core.release(entry.ino, fh);
            });
        it("snapshots declared open fields once, including inherited access, before awaiting", async () => {
            const { core, backing } = await fixture();
            const entry = await core.lookup(core.root, encode("value"));
            let accessReads = 0, signalReads = 0, specialReads = 0;
            const signal = new AbortController().signal;
            const settings = Object.create({ get access() { accessReads++; return "read"; } });
            Object.defineProperties(settings, {
                signal: { get() { signalReads++; return signal; }, enumerable: true },
                special: { get() { specialReads++; return undefined; }, enumerable: true }
            });
            const open = vi.spyOn(backing, "open");
            const fh = await core.open(entry.ino, settings);
            expect([accessReads, signalReads, specialReads]).toEqual([1, 1, 1]);
            expect(open.mock.calls[0]![1]).toMatchObject({ access: "read" });
            await core.release(entry.ino, fh);
            if (name === "readonly")
                await expect(core.open(entry.ino, Object.create({ access: "write" }))).rejects.toMatchObject({ code });
            else {
                const writable = await core.open(entry.ino, Object.create({ access: "write" }));
                expect(open.mock.calls[1]![1]).toMatchObject({ access: "write" });
                await core.write!(entry.ino, writable, 0n, encode("xyz"));
                await core.release(entry.ino, writable);
            }
        });
        it("preserves inherited cancellation before acquiring an open handle", async () => {
            const { core, backing } = await fixture();
            const entry = await core.lookup(core.root, encode("value"));
            const reason = new Error("caller cancelled");
            const open = vi.spyOn(backing, "open");
            await expect(core.open(entry.ino, Object.create({ signal: AbortSignal.abort(reason) }))).rejects.toBe(reason);
            expect(open).not.toHaveBeenCalled();
        });
        it("reads an own access getter once and forwards inherited synchronization", async () => {
            const { core, backing } = await fixture();
            const entry = await core.lookup(core.root, encode("value"));
            const settings = Object.create({ synchronization: "all" });
            let reads = 0;
            Object.defineProperty(settings, "access", { enumerable: true, get() { reads++; return "read"; } });
            const open = vi.spyOn(backing, "open");
            const fh = await core.open(entry.ino, settings);
            expect(reads).toBe(1);
            expect(open.mock.calls[0]![1]).toMatchObject({ access: "read", synchronization: "all" });
            await core.release(entry.ino, fh);
        });
        it("snapshots open controls before pending work and preserves special-file opt-in", async () => {
            const { core, backing } = await fixture();
            const entry = await core.lookup(core.root, encode("value"));
            let enter!: () => void, resume!: () => void;
            const entered = new Promise<void>(resolve => { enter = resolve; });
            const gate = new Promise<void>(resolve => { resume = resolve; });
            const open = backing.open.bind(backing);
            const observed: FuseOpenOptions[] = [];
            vi.spyOn(backing, "open").mockImplementationOnce(async (ino, options) => {
                enter();
                await gate;
                observed.push(options!);
                return open(ino, options);
            });
            const settings: {
                access: "read" | "write";
                signal?: AbortSignal;
            } = { access: "read" };
            const pending = core.open(entry.ino, settings);
            await entered;
            settings.access = "write";
            settings.signal = AbortSignal.abort(new Error("too late"));
            resume();
            const fh = await pending;
            expect(observed[0]?.access).toBe("read");
            expect(observed[0]?.signal?.aborted).toBe(false);
            await core.release(entry.ino, fh);
            await expect(core.open(entry.ino, { special: "character" })).rejects.toMatchObject({ code: "ENOTSUP" });
            expect(vi.mocked(backing.open).mock.calls[1]?.[1]).toMatchObject({ special: "character" });
        });
        it("isolates aliases and handle ownership without destroying the backing", async () => {
            const { memory, backing, core: first } = await fixture();
            const second = wrap(memory);
            onTestFinished(() => second.destroy());
            const destroy = vi.spyOn(backing, "destroy");
            const a = await first.lookup(first.root, encode("value"));
            const b = await second.lookup(second.root, encode("value"));
            expect(a.ino).toBe(b.ino);
            const fh = await second.open(b.ino);
            await expect(first.forget(a.ino, 2)).rejects.toMatchObject({ code: "EINVAL" });
            await expect(first.release(a.ino, fh)).rejects.toMatchObject({ code: "EBADF" });
            await first.destroy();
            expect(destroy).not.toHaveBeenCalled();
            expect(await second.read(b.ino, fh, 0n, 3)).toEqual(encode("abc"));
            await second.release(b.ino, fh);
            await second.forget(b.ino, 1);
        });
        it("drains reads before destruction and rejects every subsequent operation", async () => {
            const { core, view, backing } = await fixture();
            const entry = await core.lookup(core.root, encode("value"));
            const fh = await core.open(entry.ino);
            let enter!: () => void, resume!: () => void;
            const entered = new Promise<void>(resolve => { enter = resolve; });
            const gate = new Promise<void>(resolve => { resume = resolve; });
            const read = backing.read.bind(backing);
            vi.spyOn(backing, "read").mockImplementationOnce(async (...args) => { enter(); await gate; return read(...args); });
            const release = vi.spyOn(backing, "release");
            const pending = core.read(entry.ino, fh, 0n, 3);
            await entered;
            const closing = core.destroy();
            expect(core.destroy()).toBe(closing);
            expect(view).toBe(core);
            const controller = new AbortController();
            controller.abort(new Error("cancelled"));
            const options = { signal: controller.signal };
            try {
                for (const operation of [
                    () => core.lookup(core.root, encode("value"), options),
                    () => core.getattr(entry.ino, fh, options),
                    () => core.access(entry.ino, 2, options),
                    () => core.open(entry.ino, { access: "write", ...options }),
                    () => core.read(entry.ino, fh, 0n, 1, options),
                    () => core.readlink(entry.ino, options),
                    () => core.release(entry.ino, fh),
                    () => core.forget(entry.ino, 1)
                ])
                    await expect(operation()).rejects.toMatchObject({ code: "EBADF" });
                expect(release).not.toHaveBeenCalled();
            }
            finally {
                resume();
                await pending;
                await closing;
            }
            expect(release).toHaveBeenCalledOnce();
        });
        it("retires a late cancelled lookup during destroy without losing the abort reason", async () => {
            const { core, backing } = await fixture();
            let enter!: () => void, resume!: () => void;
            const entered = new Promise<void>(resolve => { enter = resolve; });
            const gate = new Promise<void>(resolve => { resume = resolve; });
            const lookup = backing.lookup.bind(backing);
            vi.spyOn(backing, "lookup").mockImplementationOnce(async (...args) => {
                const entry = await lookup(...args);
                enter();
                await gate;
                return entry;
            });
            const forget = vi.spyOn(backing, "forget");
            const controller = new AbortController();
            const reason = new Error("cancel lookup");
            const pending = core.lookup(core.root, encode("value"), { signal: controller.signal });
            const rejected = expect(pending).rejects.toBe(reason);
            await entered;
            controller.abort(reason);
            const closing = core.destroy();
            expect(forget).not.toHaveBeenCalled();
            resume();
            await rejected;
            await closing;
            expect(forget).toHaveBeenCalledOnce();
        });
        it("releases a late cancelled open once while destroy drains it", async () => {
            const { core, backing } = await fixture();
            const entry = await core.lookup(core.root, encode("value"));
            let enter!: () => void, resume!: () => void;
            const entered = new Promise<void>(resolve => { enter = resolve; });
            const gate = new Promise<void>(resolve => { resume = resolve; });
            const open = backing.open.bind(backing);
            vi.spyOn(backing, "open").mockImplementationOnce(async (...args) => {
                const fh = await open(...args);
                enter();
                await gate;
                return fh;
            });
            const release = vi.spyOn(backing, "release");
            const controller = new AbortController();
            const reason = new Error("cancel open");
            const pending = core.open(entry.ino, { signal: controller.signal });
            const rejected = expect(pending).rejects.toBe(reason);
            await entered;
            controller.abort(reason);
            const closing = core.destroy();
            expect(release).not.toHaveBeenCalled();
            resume();
            await rejected;
            await closing;
            expect(release).toHaveBeenCalledOnce();
        });
        it("retains backing scoped cancellation and budget authority", async () => {
            const memory = createMemoryFuseFileSystem();
            const controller = new AbortController();
            const charge = vi.fn();
            const backing = scopeFuseFileSystem(memory, charge, controller.signal);
            const core = wrap(backing);
            onTestFinished(async () => { await core?.destroy(); await backing.destroy(); await memory.destroy(); });
            await core.getattr(core.root);
            expect(charge).toHaveBeenCalledOnce();
            controller.abort(false);
            await expect(core.getattr(core.root)).rejects.toBe(false);
            expect(charge).toHaveBeenCalledOnce();
        });
    });
it("rejects native readonly write access before calling the backing", async () => {
    const memory = createMemoryFuseFileSystem();
    const backing = memory;
    const core = createReadOnlyFuseFileSystem(memory);
    const access = vi.spyOn(backing, "access");
    try {
        for (const mask of [2, 3, 6, 7])
            await expect(core.access(core.root, mask)).rejects.toMatchObject({ code: "EROFS" });
        expect(access).not.toHaveBeenCalled();
        for (const mask of [-1, 8, 1.5, NaN])
            await expect(core.access(core.root, mask)).rejects.toMatchObject({ code: "EINVAL" });
        await core.access(core.root, 4);
        expect(access).toHaveBeenCalledOnce();
    }
    finally {
        await core.destroy();
        await backing.destroy();
    }
});
