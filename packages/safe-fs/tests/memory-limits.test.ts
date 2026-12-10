import { createTrackedMemoryFuseFileSystem, memoryLedgers, memoryUsage } from './helpers/memory-ledger.js';
import { readFuseFile, writeFuseFile, statFusePath, readFuseDirectory, readFuseFileStream, openFuseFile, readlinkFusePath } from '../src/fs/fuse-runtime.js';
import { mkdirFusePath, renameFusePath, removeFusePath, linkFusePath, setattrFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { toByteSource } from '../src/contracts/io.js';
import assert from "node:assert/strict";
import { test, vi, onTestFinished } from "vitest";
import * as memory from "../src/fs/memory/index.js";
import { FsError } from "../src/contracts/errors.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
const bytes = (length: number, value = 1): Uint8Array => new Uint8Array(length).fill(value);
async function seed(fs: FuseFileSystem, name: string, value: Uint8Array): Promise<void> {
    const entry = await fs.publish!(fs.root, new TextEncoder().encode(name), toByteSource(value), { expected: null });
    await fs.forget(entry.ino, 1);
}
const code = (expected: string) => (error: unknown): boolean => error instanceof FsError && error.code === expected;
test("same-size truncate preserves data without reserving duplicate capacity", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 10 * 1024 * 1024 });
    onTestFinished(() => filesystem.destroy());
    const handle = await openFuseFile(filesystem, "/f", { flag: "w", access: "readwrite" });
    onTestFinished(() => handle.release());
    const size = 8n * 1024n * 1024n;
    await filesystem.setattr!(handle.ino, { size }, handle.fh);
    await filesystem.write!(handle.ino, handle.fh, 0n, Uint8Array.of(7));
    const before = await filesystem.getattr(handle.ino, handle.fh);
    const usage = memoryUsage(filesystem);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Number(before.mtimeNs! / 1000000n) + 1000);
    onTestFinished(() => clock.mockRestore());
    const after = await filesystem.setattr!(handle.ino, { size }, handle.fh);
    assert.equal(after.size, size);
    assert.deepEqual(memoryUsage(filesystem), usage);
    assert.deepEqual(await filesystem.read(handle.ino, handle.fh, 0n, 2), Uint8Array.of(7, 0));
    assert.deepEqual(await filesystem.read(handle.ino, handle.fh, size - 1n, 1), Uint8Array.of(0));
    assert.ok(after.mtimeNs! > before.mtimeNs!);
    assert.ok(after.ctimeNs! > before.ctimeNs!);
    assert.notEqual(after.revision, before.revision);
});
test("Memory defaults are unlimited, frozen, and shared by native factory", () => {
    assert.deepEqual(memory.defaultMemoryFileSystemLimits, {
        maxPathBytes: Infinity, maxPathComponents: Infinity,
        maxFileBytes: Infinity, maxRetainedBytes: Infinity, maxMetadataUnits: Infinity,
    });
    assert.ok(Object.isFrozen(memory.defaultMemoryFileSystemLimits));
    const filesystem = createTrackedMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const ledger = memoryLedgers.get(filesystem)! as {
        limits: memory.MemoryFileSystemLimits;
    };
    assert.deepEqual(ledger.limits, memory.defaultMemoryFileSystemLimits);
    assert.ok(Object.isFrozen(ledger.limits));
});
test("explicit unlimited memory options match omitted limits", async () => {
    for (const value of [undefined, Infinity]) {
        const create = createTrackedMemoryFuseFileSystem;
        const filesystem = create({ maxFileBytes: value, maxRetainedBytes: value, maxMetadataUnits: value, maxBytes: value });
        onTestFinished(() => filesystem.destroy());
        await mkdirFusePath(filesystem, "/dir");
        await writeFuseFile(filesystem, "/dir/f", bytes(32));
        await writeFuseFile(filesystem, "/dir/f", bytes(32), { flag: "a" });
        assert.deepEqual(await readFuseFile(filesystem, "/dir/f"), bytes(64));
        await removeFusePath(filesystem, "/dir/f");
        await writeFuseFile(filesystem, "/dir/g", bytes(64));
    }
});
test("native factory enforces snapshotted options", async () => {
    const create = createTrackedMemoryFuseFileSystem;
    const options = { maxFileBytes: 2, maxRetainedBytes: 32, maxMetadataUnits: 4 };
    const filesystem = create(options);
    onTestFinished(() => filesystem.destroy());
    options.maxFileBytes = 20;
    options.maxMetadataUnits = 20;
    await assert.rejects(seed(filesystem, "f", bytes(3)), code("EFBIG"));
    assert.deepEqual(await readFuseDirectory(filesystem, "/"), []);
    await writeFuseFile(filesystem, "/f", bytes(2));
    await assert.rejects(mkdirFusePath(filesystem, "/d"), code("ENOSPC"));
});
test("provided invalid options and accessors are rejected without getter invocation", () => {
    for (const key of ["maxFileBytes", "maxRetainedBytes", "maxMetadataUnits", "maxBytes"]) {
        for (const value of [null, -Infinity, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
            assert.throws(() => Reflect.apply(createTrackedMemoryFuseFileSystem, undefined, [{ [key]: value }]), RangeError);
        }
    }
    assert.throws(() => createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 0 }), RangeError);
    assert.throws(() => Reflect.apply(createTrackedMemoryFuseFileSystem, undefined, [{ unknown: 1 }]), TypeError);
    let calls = 0;
    assert.throws(() => createTrackedMemoryFuseFileSystem(Object.defineProperty({}, "maxFileBytes", {
        get() { calls++; return 1; },
    })), TypeError);
    assert.equal(calls, 0);
});
test("root consumes one metadata unit; zero-byte and root-only stores are valid", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 0, maxMetadataUnits: 1, maxFileBytes: 0 });
    onTestFinished(() => filesystem.destroy());
    assert.equal((await statFusePath(filesystem, "/")).type, "directory");
    for (const operation of [() => mkdirFusePath(filesystem, "/d"), () => writeFuseFile(filesystem, "/f", bytes(0)), () => symlinkFusePath(filesystem, "f", "/s")]) {
        await assert.rejects(operation(), code("ENOSPC"));
    }
    await assert.rejects(readFuseDirectory(filesystem, "/"), code("ENOSPC"));
    await assert.rejects(filesystem.lookup(filesystem.root, new TextEncoder().encode("f")), code("ENOENT"));
});
test("hardlinks charge names, not duplicate inodes or data", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 8, maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    await seed(filesystem, "f", bytes(4));
    await linkFusePath(filesystem, "/f", "/g");
    assert.equal((await statFusePath(filesystem, "/f")).ino, (await statFusePath(filesystem, "/g")).ino);
    await assert.rejects(linkFusePath(filesystem, "/f", "/h"), code("ENOSPC"));
    await removeFusePath(filesystem, "/f");
    await linkFusePath(filesystem, "/g", "/h");
    await removeFusePath(filesystem, "/g");
    await removeFusePath(filesystem, "/h");
    await writeFuseFile(filesystem, "/f", bytes(6));
    await assert.rejects(writeFuseFile(filesystem, "/g", bytes(0)), code("ENOSPC"));
});
test("names and symlink targets use two bytes per UTF-16 code unit", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 8, maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    await symlinkFusePath(filesystem, "🙂", "/é");
    await linkFusePath(filesystem, "/é", "/x");
    assert.equal(await readlinkFusePath(filesystem, "/x"), "🙂");
    await assert.rejects(mkdirFusePath(filesystem, "/d"), code("ENOSPC"));
    await removeFusePath(filesystem, "/é");
    await removeFusePath(filesystem, "/x");
    await mkdirFusePath(filesystem, "/four");
    await assert.rejects(writeFuseFile(filesystem, "/f", bytes(0)), code("ENOSPC"));
});
test("per-file refusal precedes write, append and truncate effects", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxFileBytes: 2 });
    onTestFinished(() => filesystem.destroy());
    await assert.rejects(seed(filesystem, "absent", bytes(3)), code("EFBIG"));
    assert.deepEqual(await readFuseDirectory(filesystem, "/"), []);
    await writeFuseFile(filesystem, "/f", bytes(2, 7));
    await assert.rejects(writeFuseFile(filesystem, "/f", bytes(1), { flag: "a" }), code("EFBIG"));
    await assert.rejects(writeFuseFile(filesystem, "/f", bytes(1), { flag: "a" }), code("EFBIG"));
    await assert.rejects(setattrFusePath(filesystem, "/f", { size: BigInt(3) }), code("EFBIG"));
    assert.deepEqual(await readFuseFile(filesystem, "/f"), bytes(2, 7));
});
test("replacement and copy reserve before allocation and preserve old destinations on refusal", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 8 });
    onTestFinished(() => filesystem.destroy());
    await seed(filesystem, "f", bytes(4, 7));
    await assert.rejects(filesystem.publish!(filesystem.root, new TextEncoder().encode("f"), toByteSource(bytes(4, 8)), { expected: (await statFusePath(filesystem, "/f")).revision! }), code("ENOSPC"));
    await assert.rejects(filesystem.publish!(filesystem.root, new TextEncoder().encode("g"), readFuseFileStream(filesystem, "/f"), {
        expected: (await statFusePath(filesystem, "/g").catch(error => { if (code("ENOENT")(error))
            return undefined; throw error; }))?.revision ?? null
    }), code("ENOSPC"));
    assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)), ["f"]);
    assert.deepEqual(await readFuseFile(filesystem, "/f"), bytes(4, 7));
    await setattrFusePath(filesystem, "/f", { size: BigInt(0) });
    await writeFuseFile(filesystem, "/f", bytes(6));
});
test("backing capacity is charged instead of logical file length", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 100, maxFileBytes: 128 });
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/f", bytes(1), { flag: "a" });
    assert.equal(memoryUsage(filesystem)[0] - 2, 64);
    await mkdirFusePath(filesystem, "/abcdefghijklmnopq");
    await assert.rejects(writeFuseFile(filesystem, "/g", bytes(0)), code("ENOSPC"));
    await removeFusePath(filesystem, "/f");
    await writeFuseFile(filesystem, "/g", bytes(4));
});
test("either finite byte ceiling independently bounds small allocation backing capacity", async () => {
    for (const [options, capacity] of [
        [{ maxFileBytes: 4 }, 4],
        [{ maxRetainedBytes: 200 }, 64],
    ] as const) {
        const filesystem = createTrackedMemoryFuseFileSystem(options);
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/f", bytes(1), { flag: "a" });
        assert.equal(memoryUsage(filesystem)[0] - 2, capacity);
    }
});
test("geometric growth is clamped to file and retained limits without repeated copying", async () => {
    const small = createTrackedMemoryFuseFileSystem({ maxFileBytes: 4, maxRetainedBytes: 10 });
    onTestFinished(() => small.destroy());
    await writeFuseFile(small, "/f", bytes(1), { flag: "a" });
    await writeFuseFile(small, "/f", bytes(2), { flag: "a" });
    await writeFuseFile(small, "/f", bytes(1), { flag: "a" });
    assert.equal((await statFusePath(small, "/f")).size, 4n);
    assert.ok(memoryUsage(small)[0] - 2 <= 4);
    const filesystem = createTrackedMemoryFuseFileSystem({ maxFileBytes: 128, maxRetainedBytes: 1024 });
    onTestFinished(() => filesystem.destroy());
    const ledger = memoryLedgers.get(filesystem)!;
    const reserve = ledger.reserve.bind(ledger);
    let allocations = 0;
    const spy = vi.spyOn(ledger, "reserve").mockImplementation((bytes, units, syscall, path) => {
        if (bytes > 0 && units === 0)
            allocations++;
        return reserve(bytes, units, syscall, path);
    });
    onTestFinished(() => spy.mockRestore());
    for (let index = 0; index < 96; index++) {
        await writeFuseFile(filesystem, "/f", bytes(1), { flag: "a" });
    }
    assert.equal((await statFusePath(filesystem, "/f")).size, 96n);
    assert.ok(allocations <= 3);
});
test("recursive mkdir admits a bounded prefix and recursive removal refunds names and inodes", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 5 });
    onTestFinished(() => filesystem.destroy());
    await assert.rejects(mkdirFusePath(filesystem, "/a/b/c", { recursive: true }), code("ENOSPC"));
    assert.equal((await statFusePath(filesystem, "/a/b")).type, "directory");
    await assert.rejects(statFusePath(filesystem, "/a/b/c"), code("ENOENT"));
    await filesystem.removeTree!(filesystem.root, new TextEncoder().encode("a"), { expected: (await statFusePath(filesystem, "/a")).revision! });
    await mkdirFusePath(filesystem, "/f");
    await mkdirFusePath(filesystem, "/g");
    await assert.rejects(mkdirFusePath(filesystem, "/d"), code("ENOSPC"));
});
test("rename reserves only positive name growth and refunds replaced entries", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 6, maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/ab", bytes(2));
    await renameFusePath(filesystem, "/ab", "/cd");
    await assert.rejects(renameFusePath(filesystem, "/cd", "/long"), code("ENOSPC"));
    await renameFusePath(filesystem, "/cd", "/f");
    assert.deepEqual(await readFuseFile(filesystem, "/f"), bytes(2));
    const replacement = createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 6 });
    onTestFinished(() => replacement.destroy());
    await writeFuseFile(replacement, "/f", bytes(1, 7));
    await writeFuseFile(replacement, "/g", bytes(1, 8));
    await renameFusePath(replacement, "/f", "/g");
    await mkdirFusePath(replacement, "/d");
    assert.deepEqual(await readFuseFile(replacement, "/g"), bytes(1, 7));
});
test("unlinked read handles retain inode, buffer and path charges until idempotent close", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 12, maxMetadataUnits: 6 });
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/f", bytes(2, 7));
    const handle = await openFuseFile(filesystem, "/f", { flag: "r" });
    await removeFusePath(filesystem, "/f");
    assert.equal((await filesystem.getattr(handle.ino, handle.fh)).nlink, 0n);
    assert.deepEqual(await filesystem.read(handle.ino, handle.fh, BigInt(0), 2), bytes(2, 7));
    await assert.rejects(writeFuseFile(filesystem, "/g", bytes(5)), code("ENOSPC"));
    await handle.release();
    await handle.release();
    await writeFuseFile(filesystem, "/g", bytes(5));
    await assert.rejects(writeFuseFile(filesystem, "/h", bytes(5)), code("ENOSPC"));
});
test("active read streams retain old generations through overwrite", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 20 });
    onTestFinished(() => filesystem.destroy());
    await seed(filesystem, "f", bytes(4, 7));
    const reader = readFuseFileStream(filesystem, "/f", { chunkSize: 1 })[Symbol.asyncIterator]();
    assert.deepEqual((await reader.next()).value, bytes(1, 7));
    const published = await filesystem.publish!(filesystem.root, new TextEncoder().encode("f"), toByteSource(bytes(4, 8)), { expected: (await statFusePath(filesystem, "/f")).revision! });
    await filesystem.forget(published.ino, 1);
    assert.deepEqual((await reader.next()).value, bytes(1, 7));
    await assert.rejects(writeFuseFile(filesystem, "/g", bytes(9)), code("ENOSPC"));
    assert.ok(reader.return);
    await reader.return(undefined);
    await writeFuseFile(filesystem, "/g", bytes(9));
    assert.deepEqual(await readFuseFile(filesystem, "/f"), bytes(4, 8));
});
test("read handles observe replacement data without retaining obsolete generations", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 14, maxFileBytes: 4 });
    onTestFinished(() => filesystem.destroy());
    await seed(filesystem, "f", bytes(4, 7));
    const handle = await openFuseFile(filesystem, "/f", { flag: "r" });
    await writeFuseFile(filesystem, "/f", bytes(4, 8));
    assert.deepEqual(await filesystem.read(handle.ino, handle.fh, BigInt(0), 4), bytes(4, 8));
    await writeFuseFile(filesystem, "/g", bytes(2));
    await handle.release();
});
test("stream quota failure preserves accepted chunks and releases its reservation", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxFileBytes: 4, maxRetainedBytes: 10, maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    let closed = false;
    await assert.rejects(writeFuseFile(filesystem, "/f", (async function* () {
        try {
            yield bytes(2, 7);
            yield bytes(3, 8);
        }
        finally {
            closed = true;
        }
    })()), code("EFBIG"));
    assert.ok(closed);
    assert.deepEqual(await readFuseFile(filesystem, "/f"), bytes(2, 7));
    await linkFusePath(filesystem, "/f", "/g");
});
test("active unlinked writes retain ownership until completion", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    let resume!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const writing = writeFuseFile(filesystem, "/f", (async function* () {
        yield bytes(1);
        entered();
        await gate;
        yield bytes(1);
    })());
    await ready;
    try {
        await removeFusePath(filesystem, "/f");
        await assert.rejects(writeFuseFile(filesystem, "/g", bytes(0)), code("ENOSPC"));
    }
    finally {
        resume();
        await writing;
    }
    await writeFuseFile(filesystem, "/g", bytes(0));
});
test("aborted readers and failed writers release active reservations and preserve reasons", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/f", bytes(2));
    const controller = new AbortController();
    const reader = readFuseFileStream(filesystem, "/f", { chunkSize: 1, signal: controller.signal })[Symbol.asyncIterator]();
    await reader.next();
    controller.abort(null);
    await assert.rejects(reader.next(), reason => reason === null);
    await assert.rejects(writeFuseFile(filesystem, "/f", (async function* () {
        yield bytes(1);
        throw false;
    })()), reason => reason === false);
    await linkFusePath(filesystem, "/f", "/g");
});
test("caller-owned reads and stat observations do not delay known ownership release", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 6, maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/f", bytes(4, 7));
    const observation = await statFusePath(filesystem, "/f");
    const output = await readFuseFile(filesystem, "/f");
    await removeFusePath(filesystem, "/f");
    await writeFuseFile(filesystem, "/g", bytes(4, 8));
    assert.equal(observation.size, 4n);
    assert.deepEqual(output, bytes(4, 7));
});
test("factory remains a validated generic filesystem factory without dropping options", async () => {
    const create = createTrackedMemoryFuseFileSystem;
    const filesystem = await create({ maxFileBytes: 2 });
    onTestFinished(() => filesystem.destroy());
    await assert.rejects(seed(filesystem, "f", bytes(3)), code("EFBIG"));
    const unlimited = create({ maxFileBytes: undefined });
    onTestFinished(() => unlimited.destroy());
    await writeFuseFile(unlimited, "/f", bytes(3));
});
test.each([[1, true], [64, true], [1, false], [64, false]] as const)("failed native %i-byte allocation refunds publication (limited=%s)", async (size, limited) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    const fs = createTrackedMemoryFuseFileSystem(limited ? { maxRetainedBytes: size + 2, maxMetadataUnits: 4 } : {});
    onTestFinished(() => fs.destroy());
    const input = bytes(size), name = new TextEncoder().encode("f"), source = toByteSource(input);
    const baseline = memoryUsage(fs);
    const NativeUint8Array = globalThis.Uint8Array;
    let failedAllocations = 0, failure: unknown;
    globalThis.Uint8Array = new Proxy(NativeUint8Array, {
        construct(target, args, newTarget) {
            if (args[0] === size) {
                failedAllocations++;
                throw new RangeError("injected native allocation failure");
            }
            return Reflect.construct(target, args, newTarget);
        }
    });
    try {
        clock.mockReturnValue(200);
        await fs.publish!(fs.root, name, source, { expected: null });
    }
    catch (error) {
        failure = error;
    }
    finally {
        globalThis.Uint8Array = NativeUint8Array;
        clock.mockRestore();
    }
    assert.ok(code("EFBIG")(failure));
    assert.equal(failedAllocations, 1);
    assert.deepEqual(memoryUsage(fs), baseline);
    assert.equal((await fs.getattr(fs.root)).mtimeNs, 100000000n);
    await assert.rejects(fs.lookup(fs.root, name), code("ENOENT"));
    await seed(fs, "f", input);
    assert.deepEqual(await readFuseFile(fs, "/f"), input);
});
test("multiple handles consume distinct units and close refunds only once", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 5 });
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/f", bytes(1));
    const first = await openFuseFile(filesystem, "/f", { flag: "r" });
    const second = await openFuseFile(filesystem, "/f", { flag: "r" });
    await assert.rejects(openFuseFile(filesystem, "/f", { flag: "r" }), code("ENOSPC"));
    await first.release();
    await first.release();
    const third = await openFuseFile(filesystem, "/f", { flag: "r" });
    await assert.rejects(openFuseFile(filesystem, "/f", { flag: "r" }), code("ENOSPC"));
    await removeFusePath(filesystem, "/f");
    await second.release();
    await third.release();
    await writeFuseFile(filesystem, "/g", bytes(0));
    await mkdirFusePath(filesystem, "/d");
});
test("reader exhaustion releases its unit while a failed handle read does not close the handle", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/f", bytes(2));
    for await (const chunk of readFuseFileStream(filesystem, "/f", { chunkSize: 1 }))
        assert.equal(chunk.byteLength, 1);
    const handle = await openFuseFile(filesystem, "/f", { flag: "r" });
    await assert.rejects(filesystem.read(handle.ino, handle.fh, BigInt(-1), 1), code("EINVAL"));
    await assert.rejects(linkFusePath(filesystem, "/f", "/g"), code("ENOSPC"));
    await handle.release();
    await linkFusePath(filesystem, "/f", "/g");
});
test("copy refusal preserves an existing destination and deletion frees its charge", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 14 });
    onTestFinished(() => filesystem.destroy());
    await seed(filesystem, "f", bytes(4, 7));
    await seed(filesystem, "g", bytes(4, 8));
    await assert.rejects(filesystem.publish!(filesystem.root, new TextEncoder().encode("g"), readFuseFileStream(filesystem, "/f"), {
        expected: (await statFusePath(filesystem, "/g").catch(error => { if (code("ENOENT")(error))
            return undefined; throw error; }))?.revision ?? null
    }), code("ENOSPC"));
    assert.deepEqual(await readFuseFile(filesystem, "/g"), bytes(4, 8));
    await removeFusePath(filesystem, "/f");
    const copied = await filesystem.publish!(filesystem.root, new TextEncoder().encode("f"), readFuseFileStream(filesystem, "/g"), { expected: null });
    await filesystem.forget(copied.ino, 1);
    assert.deepEqual(await readFuseFile(filesystem, "/f"), bytes(4, 8));
});
test("failed unlinked streams release both their hidden inode and active storage", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 8, maxMetadataUnits: 4 });
    onTestFinished(() => filesystem.destroy());
    await assert.rejects(writeFuseFile(filesystem, "/f", (async function* () {
        yield bytes(1);
        await removeFusePath(filesystem, "/f");
        throw null;
    })()), reason => reason === null);
    await writeFuseFile(filesystem, "/g", bytes(6));
});
test("growth preserves and charges the allocation held by an existing read stream", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxFileBytes: 8, maxRetainedBytes: 12 });
    onTestFinished(() => filesystem.destroy());
    await seed(filesystem, "f", bytes(4, 7));
    const reader = readFuseFileStream(filesystem, "/f", { chunkSize: 1 })[Symbol.asyncIterator]();
    await reader.next();
    const published = await filesystem.publish!(filesystem.root, new TextEncoder().encode("f"), toByteSource(Uint8Array.of(7, 7, 7, 7, 8)), { expected: (await statFusePath(filesystem, "/f")).revision! });
    await filesystem.forget(published.ino, 1);
    assert.deepEqual((await reader.next()).value, bytes(1, 7));
    await assert.rejects(writeFuseFile(filesystem, "/g", bytes(1)), code("ENOSPC"));
    assert.ok(reader.return);
    await reader.return(undefined);
    await writeFuseFile(filesystem, "/g", bytes(1));
});
test("mount aliases share the native ledger instead of resetting capacity", async () => {
    const backing = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 8, maxMetadataUnits: 5 });
    onTestFinished(() => backing.destroy());
    const root = createTrackedMemoryFuseFileSystem();
    onTestFinished(() => root.destroy());
    const mounted = createMountFuseFileSystem([
        { path: "/", core: root, readOnly: false },
        { path: "/left", core: backing, readOnly: false },
        { path: "/right", core: backing, readOnly: false }
    ]);
    onTestFinished(() => mounted.destroy());
    await seed(backing, "f", bytes(4, 7));
    await linkFusePath(mounted, "/left/f", "/left/g");
    await assert.rejects(writeFuseFile(mounted, "/right/h", bytes(0)), code("ENOSPC"));
    assert.deepEqual(await readFuseFile(mounted, "/right/g"), bytes(4, 7));
    await removeFusePath(mounted, "/left/f");
    await removeFusePath(mounted, "/right/g");
    await writeFuseFile(mounted, "/right/h", bytes(6));
});
test("rename replacement retains an open destination until its final close", async () => {
    const filesystem = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 12, maxMetadataUnits: 6 });
    onTestFinished(() => filesystem.destroy());
    await seed(filesystem, "f", bytes(2, 7));
    await seed(filesystem, "g", bytes(2, 8));
    const previous = await openFuseFile(filesystem, "/g", { flag: "r" });
    await renameFusePath(filesystem, "/f", "/g");
    assert.deepEqual(await filesystem.read(previous.ino, previous.fh, BigInt(0), 2), bytes(2, 8));
    assert.deepEqual(await readFuseFile(filesystem, "/g"), bytes(2, 7));
    await assert.rejects(writeFuseFile(filesystem, "/h", bytes(1)), code("ENOSPC"));
    await previous.release();
    await writeFuseFile(filesystem, "/h", bytes(6));
});
for (const reason of [null, false, 0, ""]) {
    test(`pre-abort ${JSON.stringify(reason)} precedes quota admission and source acquisition`, async () => {
        const filesystem = createTrackedMemoryFuseFileSystem({ maxMetadataUnits: 4 });
        onTestFinished(() => filesystem.destroy());
        const controller = new AbortController();
        controller.abort(reason);
        let pulled = false;
        await assert.rejects(writeFuseFile(filesystem, "/f", (async function* () {
            pulled = true;
            yield bytes(1);
        })(), { signal: controller.signal }), error => error === reason);
        assert.equal(pulled, false);
        assert.deepEqual(await readFuseDirectory(filesystem, "/"), []);
        await writeFuseFile(filesystem, "/f", bytes(0));
        await assert.rejects(openFuseFile(filesystem, "/f", { flag: "r", ...{ signal: controller.signal } }), error => error === reason);
    });
}
