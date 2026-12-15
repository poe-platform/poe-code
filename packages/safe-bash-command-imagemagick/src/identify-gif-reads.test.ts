import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { readImageMetadata, withImageSource } from "@poe-code/image-ast/portable";
import { indexIdentifyGif } from "./identify-gif.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Valid 2x1 GIF frame, delay 70 ms; repeated without changing its compressed pixels.
const header = Buffer.from("47494638396102000100800000ff0000000000", "hex");
const frame = Buffer.from("21f90400070000002c0000000002000100000202040a00", "hex");
function animation(count: number) { return Buffer.concat([header, ...Array.from({ length: count }, () => frame), Buffer.from([59])]); }

it.each([10, 100, 500])("scans %i GIF frames with linear backing reads and one admission", async count => {
    const bytes = animation(count), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const charges: number[] = [];
    const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n\\n", "/in.gif"], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, i) => `${i} 2 1 ${count}\n`).join("") });
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length * 8 + 8192);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) * 8 + 8);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(charges).toEqual([bytes.length]);
    expect(bytes.equals(await readFuseFile(fs, "/in.gif"))).toBe(true);
});

function differingFrames() {
    const comment = (text: string) => Buffer.concat([Buffer.from([33, 254, text.length]), Buffer.from(text), Buffer.from([0])]);
    const application = Buffer.concat([Buffer.from([33, 255, 11]), Buffer.from("EXAMPLE0001"), Buffer.from([3, 1, 2, 3, 0])]);
    const second = Buffer.from(frame);
    second[3] = 1; // Transparency, different delay, offset, width and local palette.
    second[4] = 13;
    second[9] = 1;
    second[13] = 1;
    second[17] = 0xc1;
    return Buffer.concat([header, comment("first"), frame, comment("second"), application,
        second.subarray(0, 18), Buffer.from([0, 0, 255, 0, 255, 0, 255, 255, 0, 255, 255, 255]), second.subarray(18), Buffer.from([59])]);
}

it.each(["file", "stdin", "sequential"] as const)("preserves differing GIF frames and selectors from %s", async route => {
    const bytes = differingFrames(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", bytes);
    if (route === "sequential") vi.spyOn(fs, "fileInfo").mockResolvedValue({ seekable: false });
    const path = route === "stdin" ? "gif:-" : "/in.gif";
    for (const selector of ["", "[0]", "[1]", "[1,0,1]", "[0-1]"]) {
        const args = ["-ping", "-format", "%s %w %h %n %g %k %c %[profiles]\\n", path + selector];
        const expected = runIdentifyCliSync(args, new Map([["/in.gif", bytes]]), bytes);
        expect(expected.exitCode).toBe(0);
        const charges: number[] = [];
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } },
            stdin: (async function* () { for (let i = 0; i < bytes.length; i += 17) yield bytes.subarray(i, i + 17); })()
        })).toEqual(expected);
        expect(charges.at(-1)).toBe(bytes.length);
        if (route === "file") expect(charges).toHaveLength(1);
    }
});

it("preserves GIF timing, disposal and pixels when a ping format requests them", async () => {
    const bytes = Buffer.from("R0lGODlhAQABAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQIFAAAACwAAAAAAQABAAACAkQBACH5BAweAAAALAAAAAABAAEAgAAA/wAAAAICRAEAOw==", "base64");
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", bytes);
    const args = ["-ping", "-format", "%s:%T:%D:%[pixel:p{0,0}];", "/in.gif"];
    const expected = runIdentifyCliSync(args, new Map([["/in.gif", bytes]]));
    expect(expected).toEqual({ exitCode: 0, stderr: "", stdout: "0:20:Background:srgb(0,0,0);1:30:Previous:srgb(0,0,0);" });
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
});

it.each(["raster", "profile", "size"] as const)("preserves late malformed GIF %s records and selection validation", async fault => {
    let bytes: Buffer;
    if (fault === "raster") bytes = animation(100).subarray(0, -3);
    else if (fault === "size") {
        bytes = animation(100);
        bytes[header.length + 99 * frame.length + 13] = 0;
    } else bytes = Buffer.concat([animation(100).subarray(0, -1), Buffer.from([33, 255, 11]), Buffer.from("EXAMPLE0001"), Buffer.from([255, 1, 2])]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", bytes);
    const opened = vi.spyOn(fs, "open"), released = vi.spyOn(fs, "release");
    for (const operands of [["/in.gif"], ["/in.gif[0]"], ["/in.gif[99]"], ["/in.gif[99,0]"], ["/in.gif[0]", "/in.gif"]]) {
        opened.mockClear(); released.mockClear();
        const args = ["-ping", ...operands];
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(runIdentifyCliSync(args, new Map([["/in.gif", bytes]])));
        expect(released.mock.calls.length).toBe(opened.mock.calls.length);
    }
});

it.each(["read", "output"] as const)("closes the owned GIF input when %s is cancelled", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel GIF");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", animation(500));
    const original = fs.read.bind(fs), opened = vi.spyOn(fs, "open"), released = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const bytes = await original(...args);
        if (args[2] > 4096n) controller.abort(reason);
        return bytes;
    });
    await expect(runIdentifyCli(["-ping", "/in.gif"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(opened).toHaveBeenCalledOnce();
    expect(released).toHaveBeenCalledOnce();
});

it("keeps GIF metadata scoped to the invocation and verifies the owned revision", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-ping", "-format", "%s %w %h %n\\n", "/in.gif"];
    for (const count of [3, 5]) {
        await writeFuseFile(fs, "/in.gif", animation(count));
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, i) => `${i} 2 1 ${count}\n`).join("") });
    }
    let changed = false;
    await expect(runIdentifyCli(["-ping", "/in.gif"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) { changed = true; await writeFuseFile(fs, "/in.gif", animation(7)); }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
});


it("keeps a spilled GIF frame index readable without retaining an in-memory frame array", async () => {
    const bytes = animation(1100), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    try {
        await withImageSource(bytes, fs, signal, async source => {
            const read = await indexIdentifyGif(source, storage, signal, readImageMetadata(bytes));
            for (const page of [1099, 0, 1024]) {
                expect(await read(page, { coalesce: false })).toMatchObject({ width: 2, height: 1, pages: 1100, size: bytes.length });
            }
        });
        expect(opened).toHaveBeenCalledOnce();
    } finally { await storage.close(); }
    expect(released).toHaveBeenCalledOnce();
});
