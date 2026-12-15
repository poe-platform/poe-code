import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedImageMetadata } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished, vi } from "vitest";
import { withIdentifyFiles } from "./identify-file.js";
import { retainIdentifyMngMetadata } from "./identify-mng.js";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

function fixture(count = 100, nameSize = 64) {
    return readFileSync(new URL(`./fixtures/identify-mng/mng-${count}-name${nameSize}.mng`, import.meta.url));
}

// Complete explicit-range output recorded with ImageMagick 7.1.2-35 and -37.
for (const nameSize of [0, 64]) it.each([10, 100])(`scans %i MNG frames once (name bytes=${nameSize})`, async count => {
    const bytes = fixture(count, nameSize), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const charges: number[] = [];
    expect(await runIdentifyCli(["-ping", "-format", "%w %h\\n", `/in.mng[0-${count - 1}]`], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    })).toEqual({ exitCode: 0, stdout: "3 2\n".repeat(count), stderr: "" });
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(bytes.length + 4096);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) + 1);
    expect(charges).toEqual([bytes.length]);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it("retains bounded delay storage for reversed and repeated inspections until input release", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", fixture());
    let delay: RetainedImageMetadata["storedDelay"];
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
        for (const page of [99, 0, 42, 99]) {
            const result = await read("/in.mng", { page }, false, async metadata => {
                expect(metadata.delay).toBeUndefined();
                expect(metadata.storedDelay).toHaveProperty("length", 100);
                if (delay) expect(metadata.storedDelay).toBe(delay);
                delay = metadata.storedDelay;
                expect(await delay!.at(page)).toBe(10 + page);
                return "checked";
            });
            expect(result).toHaveProperty("formatted", "checked");
        }
        expect(await delay!.at(100)).toBeUndefined();
        expect(await read("/in.mng", { page: 1, limitInputPixels: 1 }, false))
            .toHaveProperty("error.message", "Input image exceeds pixel limit (3x2 > 1)");
    });
    await expect(delay!.at(0)).rejects.toThrow();
});

it.each(["[9-0]", "[0,0]"])("preserves complete native selected MNG output: %s", async selector => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", fixture(10));
    const pages = selector === "[0,0]" ? [0, 0] : [9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
    expect(await runIdentifyCli(["-ping", "-format", "%s %n %w %h\\n", "/in.mng" + selector], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stderr: "", stdout: pages.map((page, index) => `${selector === "[0,0]" ? index : page} ${pages.length} 3 2\n`).join("") });
    const invalid = await runIdentifyCli(["-ping", "/in.mng[10]"], { filesystem: fs, cwd: "/" });
    expect(invalid).toMatchObject({ exitCode: 1, stdout: "" });
    expect(invalid.stderr).toContain("invalid image index 10");
});

it.each(["missing-end", "late-control"])("rejects MNG %s even when selecting frame zero", async fault => {
    const bytes = fixture(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (fault === "late-control") bytes[bytes.lastIndexOf("FRAM") + 4] = 2;
    await writeFuseFile(fs, "/in.mng", fault === "missing-end" ? bytes.subarray(0, -12) : bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = await runIdentifyCli(["-ping", "/in.mng[0]"], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain(fault === "missing-end" ? "missing MEND" : "Unsupported MNG framing mode");
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["partial", "empty", "error"])("preserves %s MNG source-read behavior and releases the input", async fault => {
    const fs = createMemoryFuseFileSystem(), reason = new Error("MNG read failed");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", fixture());
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    vi.spyOn(fs, "read").mockImplementation(async (ino, fh, offset, size, options) => {
        if (offset >= 4096n && fault === "empty") return new Uint8Array();
        if (offset >= 4096n && fault === "error") throw reason;
        return original(ino, fh, offset, fault === "partial" ? Math.min(size, 257) : size, options);
    });
    const result = await runIdentifyCli(["-ping", "-format", "%w %h;", "/in.mng[99,0,99]"], { filesystem: fs, cwd: "/" });
    if (fault === "partial") expect(result).toEqual({ exitCode: 0, stdout: "3 2;3 2;3 2;", stderr: "" });
    else {
        expect(result).toMatchObject({ exitCode: 1, stdout: "" });
        expect(result.stderr).toContain(fault === "empty" ? "EIO: input/output error" : reason.message);
    }
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["read", "output", "revision"])("preserves MNG %s checks and cleanup across explicit ranges", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel MNG");
    onTestFinished(() => fs.destroy());
    const bytes = fixture();
    await writeFuseFile(fs, "/in.mng", bytes);
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const result = await original(...args);
        if (args[2] >= 4096n) controller.abort(reason);
        return result;
    });
    let changed = false;
    const result = runIdentifyCli(["-ping", "/in.mng[99,0,99]"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
        if (phase === "revision" && !changed) {
            changed = true;
            const offset = bytes.lastIndexOf("FRAM") + 5;
            bytes[offset] = bytes[offset]! ^ 1;
            await writeFuseFile(fs, "/in.mng", bytes);
        }
    } } }, undefined, controller.signal);
    if (phase === "revision") await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
    else await expect(result).rejects.toBe(reason);
    expect(open).toHaveBeenCalledTimes(phase === "revision" ? 2 : 1);
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
});

it("isolates MNG metadata between paths and invocations", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", fixture(100));
    await writeFuseFile(fs, "/other.mng", fixture(10));
    expect(await runIdentifyCli(["-ping", "-format", "%s;", "/in.mng[99]", "/other.mng[9]", "/in.mng[42]"], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: "99;9;42;", stderr: "" });
    await writeFuseFile(fs, "/in.mng", fixture(10));
    const result = await runIdentifyCli(["-ping", "/in.mng[99]"], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("invalid image index 99");
});

it("spills long MNG delay tables into caller-owned storage and releases them", async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const create = vi.spyOn(fs, "createAnonymous"), release = vi.spyOn(fs, "release");
    const delays = Array.from({ length: 5000 }, (_, index) => index / 3);
    try {
        const metadata = await retainIdentifyMngMetadata({ format: "mng", width: 3, height: 2, space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true, delay: delays }, storage, signal);
        expect(metadata.delay).toBeUndefined();
        expect(create).toHaveBeenCalledOnce();
        for (const index of [4999, 0, 2047, 2048, 4999]) expect(await metadata.storedDelay!.at(index)).toBe(delays[index]);
        const controller = new AbortController(), reason = new Error("cancel delay read");
        controller.abort(reason);
        await expect(metadata.storedDelay!.at(0, { signal: controller.signal })).rejects.toBe(reason);
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { await storage.close(); }
    expect(release).toHaveBeenCalledOnce();
});

it.each(["file", "stdin", "sequential"])("preserves MNG timing and pixel inspections from %s", async route => {
    const fs = createMemoryFuseFileSystem(), bytes = fixture(10);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mng", bytes);
    if (route === "sequential") vi.spyOn(fs, "fileInfo").mockResolvedValue({ seekable: false });
    const args = ["-ping", "-format", "%s %T %[pixel:p{0,0}];", `${route === "stdin" ? "mng:-" : "/in.mng"}[9,0,9]`];
    const expected = runIdentifyCliSync(args, new Map([["/in.mng", bytes]]), bytes);
    expect(expected.exitCode).toBe(0);
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" }, route === "stdin" ? bytes : undefined)).toEqual(expected);
});
