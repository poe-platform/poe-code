import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { FsError, type FuseFileHandle, type FuseInode } from "@poe-code/safe-fs/contracts";

import { withImageInputs } from "./image-input.js";
it("serves cross-page reads from caller-backed stdin without recharging repeated operands", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const size = 2 * 1024 * 1024 + 19;
    let charged = 0;
    const stdin = (async function* () {
        const reused = new Uint8Array(4096);
        for (let offset = 0; offset < size; offset += 4096) {
            const length = Math.min(4096, size - offset);
            for (let i = 0; i < length; i++)
                reused[i] = (offset + i) % 251;
            yield reused.subarray(0, length);
        }
    })();
    await withImageInputs({ filesystem:filesystem, cwd: "/", stdin, inputBudget: { check(total) { charged = total; } } }, undefined, new AbortController().signal, async (read) => {
        for (let repeat = 0; repeat < 2; repeat++)
            await read("-", async (source) => { expect(source.size).toBe(size); const bytes = await source.read(16380, 65536); expect(bytes).toEqual(Uint8Array.from({ length: 65536 }, (_, i) => (16380 + i) % 251)); });
    });
    expect(charged).toBe(size);
    expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
});
async function sequentialInput(options: {
    size: number;
    info?: "unavailable" | "refused";
    beforeRead?: (offset: number) => void;
    releaseError?: Error;
}) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input", Uint8Array.of(1));
    const native = fs, inputInodes = new Set<FuseInode>();
    let opened = 0, closed = 0, cursor = 0, handle: FuseFileHandle | undefined;
    const filesystem = new Proxy(native, { get(target, key) {
        if (key === "lookup") return async (...args: Parameters<typeof native.lookup>) => {
            const entry = await native.lookup(...args);
            if (new TextDecoder().decode(args[1]) === "input") inputInodes.add(entry.ino);
            return entry;
        };
        if (key === "open") return async (...args: Parameters<typeof native.open>) => {
            const acquired = await native.open(...args);
            if (inputInodes.has(args[0])) { opened++; handle = acquired; }
            return acquired;
        };
        if (key === "fileInfo") {
            if (options.info === "unavailable") return undefined;
            return async (...args: Parameters<NonNullable<typeof native.fileInfo>>) => {
                if (!inputInodes.has(args[0])) return native.fileInfo!(...args);
                expect(args[1]).toBe(handle);
                if (options.info === "refused") throw new FsError("ENOTSUP");
                return { seekable: false };
            };
        }
        if (key === "read") return async (...args: Parameters<typeof native.read>) => {
            if (!inputInodes.has(args[0])) return native.read(...args);
            expect(args[1]).toBe(handle);
            expect(args[2]).toBe(BigInt(cursor));
            expect(args[3]).toBeLessThanOrEqual(16384);
            options.beforeRead?.(cursor);
            const length = Math.min(4096, args[3], options.size - cursor);
            const bytes = Uint8Array.from({ length }, (_, i) => (cursor + i) % 251);
            cursor += length;
            return bytes;
        };
        if (key === "release") return async (...args: Parameters<typeof native.release>) => {
            await native.release(...args);
            if (inputInodes.has(args[0])) { closed++; if (options.releaseError) throw options.releaseError; }
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    return { fs, filesystem, counts: () => ({ opened, closed }) };
}
it.each([undefined, "unavailable", "refused"] as const)("spools native sequential input when seekability is %s", async info => {
    const size = 2 * 1024 * 1024 + 19;
    const { fs, filesystem, counts } = await sequentialInput({ size, ...(info ? { info } : {}) });
    let charged = 0;
    await withImageInputs({ filesystem, cwd: "/", inputBudget: { check(total) { charged = total; } } }, undefined, new AbortController().signal, async read => {
        await read("input", async source => {
            expect(source.size).toBe(size);
            expect(await source.read(16380, 65536)).toEqual(Uint8Array.from({ length: 65536 }, (_, i) => (16380 + i) % 251));
        });
    });
    expect(charged).toBe(size);
    expect(counts()).toEqual({ opened: 1, closed: 1 });
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});
it.each(["budget", "abort", "source", "consumer"] as const)("cleans streamed input backing after %s failure", async mode => {
    const controller = new AbortController(), reason = new Error(mode);
    const { fs, filesystem, counts } = await sequentialInput({ size: 300 * 4096, beforeRead(offset) {
        if (offset === 280 * 4096) {
            if (mode === "abort") controller.abort(reason);
            if (mode === "source") throw reason;
        }
    } });
    await expect(withImageInputs({ filesystem, cwd: "/", inputBudget: { check(total) {
        if (mode === "budget" && total > 1100000) throw reason;
    } } }, undefined, controller.signal, read => read("input", async () => {
        if (mode === "consumer") throw reason;
        throw new Error("consumer must not run");
    }))).rejects.toBe(reason);
    expect(counts()).toEqual({ opened: 1, closed: 1 });
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});
for (const route of ["retained", "stream"] as const) {
    it.each(["ENOENT", "ENOTDIR", "EISDIR", "EACCES", "EPERM"] as const)(`preserves consumer %s errors after ${route} input acquisition`, async code => {
        const { fs, filesystem } = await sequentialInput({ size: 1 });
        const reason = new FsError(code);
        await expect(withImageInputs({ filesystem: route === "retained" ? fs : filesystem, cwd: "/" }, undefined, new AbortController().signal, read => read("input", async () => { throw reason; }))).rejects.toBe(reason);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
    });
}
it("preserves missing-style errors after a stream has emitted input", async () => {
    const reason = new FsError("EACCES");
    const { fs, filesystem, counts } = await sequentialInput({ size: 8192, beforeRead(offset) { if (offset) throw reason; } });
    await expect(withImageInputs({ filesystem, cwd: "/" }, undefined, new AbortController().signal, read => read("input", async () => 1))).rejects.toBe(reason);
    expect(counts()).toEqual({ opened: 1, closed: 1 });
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});
it.each(["retained", "stream"] as const)("preserves missing-style %s cleanup failures", async route => {
    const reason = new FsError("ENOENT");
    const { fs, filesystem } = await sequentialInput({ size: 1, releaseError: reason });
    const native = route === "stream" ? filesystem : new Proxy(filesystem, { get(target, key) {
        if (key === "fileInfo") return fs.fileInfo!.bind(fs);
        return Reflect.get(target, key);
    } });
    await expect(withImageInputs({ filesystem: native, cwd: "/" }, undefined, new AbortController().signal, read => read("input", async () => 1))).rejects.toBe(reason);
});

it("retires streamed input backing before the consumer publishes output", async () => {
    const { fs, filesystem, counts } = await sequentialInput({ size: 2 * 1024 * 1024 });
    await withImageInputs({ filesystem, cwd: "/" }, undefined, new AbortController().signal, async read => {
        await read("input", async source => {
            expect(await source.read(1048575, 2)).toEqual(Uint8Array.of(1048575 % 251, 1048576 % 251));
            await read.close();
            expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
        });
    });
    expect(counts()).toEqual({ opened: 1, closed: 1 });
});
