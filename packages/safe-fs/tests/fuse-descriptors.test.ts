import { mkdirFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import { expect, it, onTestFinished, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { ByteSource } from "../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, resolveFusePath } from "../src/fs/fuse-runtime.js";
import { openCommandFile } from "../../safe-bash-contracts/src/filesystem-descriptor.js";
import { descriptorFileSystem } from "../../safe-bash/src/shell/descriptor-filesystem.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const sink = { async write() { } };
const failInputLimit = (): never => { throw new FsError("EFBIG"); };
function io(stdin: ByteSource = (async function* () { })()) { return { stdin, stdout: sink, stderr: sink }; }
it("routes ordinary native reads and descriptor aliases without pathname reads", async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("native"));
    await mkdirFusePath(backing, "/dev");
    await writeFuseFile(backing, "/dev/stdin", bytes("historical"));
    await symlinkFusePath(backing, "/dev/fd/0", "/alias");
    const cleanupFailures: unknown[] = [];
    const fs = descriptorFileSystem(backing, io((async function* () { yield bytes("borrowed"); })()), 20, failInputLimit, cleanupFailures);
    onTestFinished(async () => { await fs.destroy(); expect(cleanupFailures).toEqual([]); });
    expect(fs).toBeDefined();
    expect(await readFuseFile(fs, "/file")).toEqual(bytes("native"));
    expect(await readFuseFile(fs, "/alias", { maxBytes: 20 })).toEqual(bytes("borrowed"));
});
it("bounds sequential descriptor reads and releases only the borrowed iterator", async () => {
    let finalized = 0;
    const input = (async function* () {
        try {
            yield Buffer.from("abcdef");
            yield bytes("g");
        }
        finally {
            finalized++;
        }
    })();
    const cleanupFailures: unknown[] = [];
    const fs = descriptorFileSystem(createMemoryFuseFileSystem(), io(input), 20, failInputLimit, cleanupFailures);
    onTestFinished(async () => { await fs.destroy(); expect(cleanupFailures).toEqual([]); });
    expect(fs).toBeDefined();
    const entry = await resolveFusePath(fs, "/dev/stdin");
    const fh = await fs.open(entry.ino, { special: "character" });
    await entry.forget();
    const first = await fs.read(entry.ino, fh, 0n, 2);
    expect(first).toEqual(bytes("ab"));
    await expect(fs.read(entry.ino, fh, 0n, 2)).rejects.toMatchObject({ code: "ESPIPE" });
    first.fill(0);
    expect(await fs.read(entry.ino, fh, 2n, 3)).toEqual(bytes("cde"));
    await fs.release(entry.ino, fh);
    expect(finalized).toBe(1);
    await expect(fs.release(entry.ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    expect(finalized).toBe(1);
});
it("rejects missing, closed and wrong-access descriptors and never overlays provided devices", async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/dev");
    await writeFuseFile(backing, "/dev/null", bytes("provided"));
    const descriptors = new Map([[0, { closed: true, input: io().stdin }], [1, { output: sink }]]);
    const cleanupFailures: unknown[] = [];
    const fs = descriptorFileSystem(backing, { ...io(), descriptors }, 20, failInputLimit, cleanupFailures);
    onTestFinished(async () => { await fs.destroy(); expect(cleanupFailures).toEqual([]); });
    expect(fs).toBeDefined();
    for (const path of ["/dev/stdin", "/dev/fd/9", "/dev/fd/9007199254740993"]) {
        await expect(readFuseFile(fs, path)).rejects.toMatchObject({ code: "ENOENT" });
    }
    await expect(readFuseFile(fs, "/dev/stdout")).rejects.toMatchObject({ code: "EACCES" });
    expect(await readFuseFile(fs, "/dev/null")).toEqual(bytes("provided"));
});
it("rejects oversized queued input before retaining it", async () => {
    let finalized = 0;
    const input = (async function* () {
        try {
            yield bytes("oversized");
        }
        finally {
            finalized++;
        }
    })();
    const cleanupFailures: unknown[] = [];
    const fs = descriptorFileSystem(createMemoryFuseFileSystem(), io(input), 3, failInputLimit, cleanupFailures);
    onTestFinished(async () => { await fs.destroy(); expect(cleanupFailures).toEqual([]); });
    expect(fs).toBeDefined();
    await expect(readFuseFile(fs, "/dev/stdin", { maxBytes: 20 })).rejects.toMatchObject({ code: "EFBIG" });
    expect(finalized).toBe(1);
});
it("cancels a pending borrowed read and finalizes its iterator once", async () => {
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
    const input = { [Symbol.asyncIterator]() {
            return {
                async next() { entered(); return new Promise<IteratorResult<Uint8Array>>(() => { }); }, return: returned,
            };
        } };
    const controller = new AbortController();
    const cleanupFailures: unknown[] = [];
    const fs = descriptorFileSystem(createMemoryFuseFileSystem(), { ...io(), stdin: input }, 20, failInputLimit, cleanupFailures);
    onTestFinished(async () => { await fs.destroy(); expect(cleanupFailures).toEqual([]); });
    const reading = readFuseFile(fs, "/dev/stdin", { signal: controller.signal, maxBytes: 20 });
    await ready;
    controller.abort(false);
    await expect(reading).rejects.toBe(false);
    expect(returned).toHaveBeenCalledOnce();
});
it("preserves the owner of a borrowed file descriptor and rejects foreign tokens", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("file"));
    const file = await openCommandFile({ fs: memory, signal: new AbortController().signal }, "/file", { flag: "r" });
    const close = vi.spyOn(file, "release");
    const entry = { file,
        input: (async function* () { yield bytes("file"); })() };
    const cleanupFailures: unknown[] = [];
    const fs = descriptorFileSystem(memory, { ...io(), descriptors: new Map([[3, entry]]) }, 20, failInputLimit, cleanupFailures);
    onTestFinished(async () => { await fs.destroy(); expect(cleanupFailures).toEqual([]); });
    expect(await readFuseFile(fs, "/dev/fd/3", { maxBytes: 20 })).toEqual(bytes("file"));
    expect(close).not.toHaveBeenCalled();
    await expect(fs.getattr({} as Parameters<typeof fs.getattr>[0])).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.release(fs.root, {} as Parameters<typeof fs.release>[1])).rejects.toMatchObject({ code: "EBADF" });
    await file.release();
    expect(close).toHaveBeenCalledOnce();
});
it("keeps a descriptor inode while a concurrent metadata acquisition fails", async () => {
    const { createDeviceFuseFileSystem } = await import("../src/fs/devices/fuse.js");
    let rejectFirst!: (reason: unknown) => void;
    let resolveSecond!: (value: {
        type: "character";
        size: bigint;
    }) => void;
    let calls = 0;
    const source = { identity: {},
        async getattr() {
            calls++;
            if (calls === 1)
                return new Promise<{
                    type: "character";
                    size: bigint;
                }>((_, reject) => { rejectFirst = reject; });
            if (calls === 2)
                return new Promise<{
                    type: "character";
                    size: bigint;
                }>(resolve => { resolveSecond = resolve; });
            return { type: "character" as const, size: 0n };
        },
        async access() { }, async open() { return { getattr: this.getattr, async read() { return new Uint8Array(); }, async release() { } }; },
    };
    const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem(), { get: () => source, keys: () => [0, 1, 2] });
    const dev = await fs.lookup(fs.root, bytes("dev"));
    const first = fs.lookup(dev.ino, bytes("stdin"));
    const second = fs.lookup(dev.ino, bytes("stdin"));
    rejectFirst(false);
    await expect(first).rejects.toBe(false);
    resolveSecond({ type: "character", size: 0n });
    const entry = await second;
    expect(await fs.getattr(entry.ino)).toMatchObject({ type: "character" });
    await fs.forget(entry.ino, 1);
    await fs.forget(dev.ino, 1);
});
