import { mkdirFusePath, removeFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { gzipSync } from "node:zlib";
import { readFuseDirectory } from "../src/runtime-core.js";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { decodedContext } from "../../safe-bash-compression-engine/src/decoded-input.js";
import { collect, input } from "../../safe-bash-io-engine/src/internal.js";
import { FileOperation } from "../../safe-bash-compression-engine/src/file-operation.js";
import { createCommandArguments } from "../../safe-bash-contracts/src/command.js";
const bytes = (value: string) => new TextEncoder().encode(value);
function operation(fs: FuseFileSystem) {
    return new FileOperation({ command: "probe", args: createCommandArguments([]).args, fs: fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () { })(),
        stdout: { async write() { } }, stderr: { async write() { } }, });
}
it("rejects cached native operations after compression retirement has cleaned up", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    memory = memory;
    const work = operation(memory), core = work.fs;
    const entry = await core.lookup(core.root, bytes("file"));
    const fh = await core.open(entry.ino);
    await work.close();
    await expect(core.read(entry.ino, fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    await expect(core.release(entry.ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    await expect(core.forget(entry.ino, 1)).rejects.toMatchObject({ code: "EBADF" });
});
it("waits for a late native acquisition and cleans it before compression retirement settles", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    const raw = memory;
    let entered!: () => void, proceed!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { proceed = resolve; });
    const forget = vi.fn(raw.forget.bind(raw));
    memory = { ...raw, forget,
        async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); entered(); await gate; return entry; },
    };
    const work = operation(memory), core = work.fs;
    const lookup = core.lookup(core.root, bytes("file"));
    const outcome = lookup.then(value => ({ value }), error => ({ error }));
    await ready;
    let settled = false;
    const closing = work.close().then(() => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    proceed();
    expect(await outcome).toHaveProperty("error");
    await closing;
    expect(forget).toHaveBeenCalledOnce();
});
it("retirement waits for cleanup of a native open acquired after cancellation", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    const raw = memory;
    let entered!: () => void, proceed!: () => void, releasing!: () => void, complete!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { proceed = resolve; });
    const releaseReady = new Promise<void>(resolve => { releasing = resolve; });
    const releaseGate = new Promise<void>(resolve => { complete = resolve; });
    const release = vi.fn(async (...args: Parameters<typeof raw.release>) => {
        releasing();
        await releaseGate;
        await raw.release(...args);
    });
    memory = { ...raw, release,
        async open(...args: Parameters<typeof raw.open>) { const fh = await raw.open(...args); entered(); await gate; return fh; },
    };
    const work = operation(memory), core = work.fs;
    const entry = await core.lookup(core.root, bytes("file"));
    const opened = core.open(entry.ino).then(value => ({ value }), error => ({ error }));
    await ready;
    let settled = false;
    const closing = work.close().then(() => { settled = true; });
    proceed();
    await releaseReady;
    expect(settled).toBe(false);
    complete();
    expect(await opened).toHaveProperty("error");
    await closing;
    expect(release).toHaveBeenCalledOnce();
    await expect(core.forget(entry.ino, 1)).rejects.toMatchObject({ code: "EBADF" });
});
it("owns a Buffer lookup name before deferring the compression operation", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    const work = operation(memory), core = work.fs;
    const name = Buffer.from("file");
    const lookup = core.lookup(core.root, name);
    name.fill(120);
    const entry = await lookup;
    expect(entry.attr.size).toBe(6n);
    await core.forget(entry.ino, 1);
    await work.close();
});
it("snapshots native compression options before deferring admission", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    const work = operation(memory), core = work.fs;
    const controls = { signal: new AbortController().signal };
    const lookup = core.lookup(core.root, bytes("file"), controls);
    controls.signal = AbortSignal.abort(new Error("late signal"));
    const entry = await lookup;
    const options: {
        access: "read" | "write";
    } = { access: "read" };
    const opening = core.open(entry.ino, options);
    options.access = "write";
    const fh = await opening;
    expect(await core.read(entry.ino, fh, 0n, 6)).toEqual(bytes("native"));
    await core.release(entry.ino, fh);
    await core.forget(entry.ino, 1);
    await work.close();
});
it("decoded command input cannot bypass decompression through the backing native core", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file.gz", gzipSync(bytes("needle\n")));
    const context = decodedContext({
        command: "probe", args: createCommandArguments([]).args, fs: memory, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () { })(),
        stdout: { async write() { } }, stderr: { async write() { } },
    }, {});
    expect(await collect(input(context, "/file.gz"), context.signal)).toEqual(bytes("needle\n"));
});
it("decoded directory listing retains native pages without decoding unopened files", async () => {
    let memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/directory");
    await writeFuseFile(memory, "/directory/first.gz", gzipSync(bytes("first")));
    await writeFuseFile(memory, "/directory/second.gz", gzipSync(bytes("second")));
    const raw = memory;
    const release = vi.spyOn(raw, "releasedir"), destroy = vi.spyOn(raw, "destroy");
    const context = decodedContext({
        command: "probe", args: createCommandArguments([]).args, fs: raw, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () { })(),
        stdout: { async write() { } }, stderr: { async write() { } },
    }, { maxDecodedBytes: 5 });
    try {
        expect((await readFuseDirectory(context.fs, "/directory")).map(entry => new TextDecoder().decode(entry.name)).sort())
            .toEqual(["first.gz", "second.gz"]);
        expect(await collect(input(context, "/directory/first.gz"), context.signal)).toEqual(bytes("first"));
        expect(release).toHaveBeenCalledOnce();
    }
    finally {
        await context.fs.destroy();
    }
    expect(destroy).not.toHaveBeenCalled();
});
it("native compression destruction releases owned pins but preserves its shared backend", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    const raw = memory, destroy = vi.spyOn(raw, "destroy");
    const release = vi.spyOn(raw, "release"), forget = vi.spyOn(raw, "forget");
    const independent = await raw.lookup(raw.root, bytes("file"));
    const work = operation(memory), core = work.fs;
    const entry = await core.lookup(core.root, bytes("file"));
    await core.open(entry.ino);
    await removeFusePath(memory, "/file");
    forget.mockClear();
    const closing = core.destroy();
    expect(core.destroy()).toBe(closing);
    await closing;
    expect(destroy).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(forget).toHaveBeenCalledOnce();
    await expect(raw.getattr(independent.ino)).resolves.toMatchObject({ size: 6n });
    await raw.forget(independent.ino, 1);
});
it("compression owns directory handles and retires only its own native authority", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    const raw = memory, releasedir = vi.spyOn(raw, "releasedir");
    const independent = await raw.opendir(raw.root);
    const work = operation(memory), core = work.fs;
    const dh = await core.opendir(core.root);
    expect(await core.readdir(core.root, dh, 0n, 0)).toEqual({ entries: [], eof: false });
    expect(await core.readdir(core.root, dh, 0n, 1)).toMatchObject({ entries: [{ name: bytes("file"), type: "file" }] });
    await work.close();
    expect(releasedir).toHaveBeenCalledExactlyOnceWith(raw.root, expect.anything());
    await expect(core.opendir(core.root)).rejects.toMatchObject({ code: "EBADF" });
    await expect(core.readdir(core.root, dh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    await expect(core.releasedir(core.root, dh)).rejects.toMatchObject({ code: "EBADF" });
    expect(await raw.readdir(raw.root, independent, 0n, 1)).toMatchObject({ entries: [{ name: bytes("file") }] });
    await raw.releasedir(raw.root, independent);
});
it("compression retirement drains a directory acquisition and its delayed cleanup", async () => {
    let memory = createMemoryFuseFileSystem(), raw = memory;
    let entered!: () => void, proceed!: () => void, releasing!: () => void, complete!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { proceed = resolve; });
    const releaseReady = new Promise<void>(resolve => { releasing = resolve; });
    const releaseGate = new Promise<void>(resolve => { complete = resolve; });
    const releasedir = vi.fn(async (...args: Parameters<typeof raw.releasedir>) => {
        releasing();
        await releaseGate;
        await raw.releasedir(...args);
    });
    memory = { ...raw, releasedir,
        async opendir(...args: Parameters<typeof raw.opendir>) { const dh = await raw.opendir(...args); entered(); await gate; return dh; },
    };
    const work = operation(memory), core = work.fs;
    const opened = core.opendir(core.root).then(value => ({ value }), error => ({ error }));
    await ready;
    let settled = false;
    const closing = work.close().then(() => { settled = true; });
    proceed();
    await releaseReady;
    expect(settled).toBe(false);
    complete();
    expect(await opened).toHaveProperty("error");
    await closing;
    expect(releasedir).toHaveBeenCalledOnce();
});
it("compression snapshots directory options and drains a pending directory page", async () => {
    let memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("native"));
    const raw = memory;
    let entered!: () => void, proceed!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { proceed = resolve; });
    const releasedir = vi.fn(raw.releasedir.bind(raw));
    memory = { ...raw, releasedir,
        async readdir(...args: Parameters<typeof raw.readdir>) { const page = await raw.readdir(...args); entered(); await gate; return page; },
    };
    const work = operation(memory), core = work.fs;
    const options = { signal: new AbortController().signal };
    const opening = core.opendir(core.root, options);
    options.signal = AbortSignal.abort(new Error("mutated options"));
    const dh = await opening;
    const reading = core.readdir(core.root, dh, 0n, 1).then(value => ({ value }), error => ({ error }));
    await ready;
    let settled = false;
    const closing = work.close().then(() => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(releasedir).not.toHaveBeenCalled();
    proceed();
    expect(await reading).toHaveProperty("error");
    await closing;
    expect(releasedir).toHaveBeenCalledOnce();
});
