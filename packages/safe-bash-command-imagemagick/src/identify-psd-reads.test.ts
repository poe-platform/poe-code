import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { encodePsdImage } from "../../image-ast/src/codecs/psd-output.js";
import type { RgbaImage } from "../../image-ast/src/ast.js";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

function document(format: "psd" | "psb") {
    const layers: RgbaImage[] = Array.from({ length: 99 }, (_, page) => {
        const width = 1 + page % 3, height = 1 + page % 2, hasAlpha = page % 2 === 0;
        return { format: "raw", depth: "uchar", density: 72, width, height, hasAlpha, channels: hasAlpha ? 4 : 3, space: "srgb", data: new Uint8Array(width * height * 4).fill(255), virtualCanvas: { width: 4, height: 4, x: page % 4 - 2, y: page % 3 - 1 } };
    });
    return encodePsdImage({ format: "raw", depth: "uchar", density: 72, width: 4, height: 4, channels: 3, space: "srgb", hasAlpha: false, data: new Uint8Array(64).fill(255), psdLayers: layers }, format);
}

it.each(["psd", "psb"] as const)("scans the %s layer table once across 100 selected frames", async format => {
    const bytes = document(format), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.psd", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const charges: number[] = [];
    const args = ["-ping", "-format", "%s %w %h %n %[channels] %g\\n", "/in.psd[0-99]"];
    const expected = runIdentifyCliSync(args, new Map([["/in.psd", bytes]]));
    expect(expected.exitCode, expected.stderr).toBe(0);
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/", inputBudget: { check(size) { charges.push(size); } } })).toEqual(expected);
    expect(bytes.length).toBeGreaterThan(8192);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) + 4);
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length + 4 * 4096);
    expect(open).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
    expect(charges).toEqual([bytes.length]);
});

it.each(["file", "stdin", "sequential"])("preserves repeated and reversed PSD selectors from %s", async route => {
    const bytes = document("psb"), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.psd", bytes);
    if (route === "sequential") vi.spyOn(fs, "fileInfo").mockResolvedValue({ seekable: false });
    for (const selector of ["[99]", "[99,0,2,99]", "[99-97]"]) {
        const args = ["-ping", "-format", "%s %w %h %n %[channels] %g\\n", (route === "stdin" ? "psd:-" : "/in.psd") + selector];
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" }, bytes))
            .toEqual(runIdentifyCliSync(args, new Map([["/in.psd", bytes]]), bytes));
    }
});

it.each(["before", "read", "output"])("releases PSD input on %s cancellation", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel PSD");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.psd", document("psd"));
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "before") controller.abort(reason);
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const bytes = await original(...args);
        if (args[2] > 0n) controller.abort(reason);
        return bytes;
    });
    await expect(runIdentifyCli(["-ping", "/in.psd[0-99]"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalledTimes(phase === "before" ? 0 : 1);
    expect(release).toHaveBeenCalledTimes(phase === "before" ? 0 : 1);
});

it("verifies the source revision after cached frame reads and reloads on the next invocation", async () => {
    const fs = createMemoryFuseFileSystem(), bytes = document("psd");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.psd", bytes);
    const replacement = Buffer.from(bytes); replacement.writeUInt32BE(5, 18);
    let changed = false;
    const release = vi.spyOn(fs, "release");
    await expect(runIdentifyCli(["-ping", "/in.psd[0-99]"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) { changed = true; await writeFuseFile(fs, "/in.psd", replacement); }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(release).toHaveBeenCalledTimes(2);
    expect(await runIdentifyCli(["-ping", "-format", "%w %h", "/in.psd[0]"], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stderr: "", stdout: "5 4" });
});

it("retires the retained table when switching input aliases or files", async () => {
    const fs = createMemoryFuseFileSystem(), bytes = document("psd"), second = Buffer.from(bytes);
    second.writeUInt32BE(5, 18);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.psd", bytes); await writeFuseFile(fs, "/second.psd", second);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const args = ["-ping", "-format", "%w %h;", "/in.psd[0]", "/./in.psd[99]", "/second.psd[0]", "/in.psd[0]"];
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" }))
        .toEqual(runIdentifyCliSync(args, new Map([["/in.psd", bytes], ["/./in.psd", bytes], ["/second.psd", second]])));
    expect(open).toHaveBeenCalledTimes(4); expect(release).toHaveBeenCalledTimes(4);
});

it.each(["short", "failure", "late layer"])("rejects PSD %s and releases its input", async fault => {
    const fs = createMemoryFuseFileSystem(), bytes = document("psd"), reason = new Error("PSD read failed");
    onTestFinished(() => fs.destroy());
    if (fault === "late layer") {
        let last = 44;
        for (let page = 0; page < 98; page++) last += 46 + (page % 2 === 0 ? 4 : 3) * 6;
        bytes[last + 20] = 255; // Last layer's first channel extends beyond the file.
    }
    await writeFuseFile(fs, "/in.psd", bytes);
    const original = fs.read.bind(fs), release = vi.spyOn(fs, "release");
    if (fault !== "late layer") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        if (args[2] > 0n) {
            if (fault === "failure") throw reason;
            return new Uint8Array();
        }
        return original(...args);
    });
    const result = await runIdentifyCli(["-ping", "/in.psd[0]"], { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(fault === "failure" ? reason.message : fault === "short" ? "EIO" : "Truncated PSD layer channel");
    expect(release).toHaveBeenCalledOnce();
});
