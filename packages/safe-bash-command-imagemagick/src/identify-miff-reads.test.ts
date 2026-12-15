import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

function sequence(count: number) {
    return Buffer.concat(Array.from({ length: count }, (_, page) => {
        const width = 32 + page % 5, height = 24 + page % 7;
        return Buffer.concat([
            Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=False\ncolumns=${width} rows=${height} depth=8\ncolorspace=sRGB\ncompression=None\ncomment={frame ${page}}\ndelay=${page + 1} ticks-per-second=60\n\f\n:\x1a`),
            Buffer.alloc(width * height * 3, page % 256)
        ]);
    }));
}

it.each([10, 100, 200])("enumerates %i MIFF frames with linear source reads and one input admission", async count => {
    const bytes = sequence(count), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.miff", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const charges: number[] = [];
    const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n %c;", "/in.miff"], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, page) =>
        `${page} ${32 + page % 5} ${24 + page % 7} ${count} frame ${page};`).join("") });
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) * 4 + 12);
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length * 4 + 8192);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(charges).toEqual([bytes.length]);
    expect(await readFuseFile(fs, "/in.miff")).toEqual(new Uint8Array(bytes));
});

it("preserves first, last, repeated and reversed MIFF selectors for files and stdin", async () => {
    const bytes = sequence(20), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.miff", bytes);
    for (const selector of ["[0]", "[19]", "[19,0,2,19]", "[19-0]"]) {
        const args = ["-ping", "-format", "%s %w %h %n %T %c;", "/in.miff" + selector];
        const expected = runIdentifyCliSync(args, new Map([["/in.miff", bytes]]));
        expect(expected.exitCode, expected.stderr).toBe(0);
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
        expect(await runIdentifyCli([...args.slice(0, -1), "miff:-" + selector], { filesystem: fs, cwd: "/" }, bytes)).toEqual(expected);
    }
});

it.each(["read", "output"])("releases the owned MIFF input on %s cancellation", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel MIFF");
    onTestFinished(() => fs.destroy());
    const bytes = sequence(20);
    await writeFuseFile(fs, "/in.miff", bytes);
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const result = await original(...args);
        if (args[2] > 4096n) controller.abort(reason);
        return result;
    });
    await expect(runIdentifyCli(["-ping", "/in.miff"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/in.miff")).toEqual(new Uint8Array(bytes));
});

it("scopes the MIFF index to the owned input and verifies its revision", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const count of [2, 3]) {
        await writeFuseFile(fs, "/in.miff", sequence(count));
        expect(await runIdentifyCli(["-ping", "-format", "%n;", "/in.miff"], { filesystem: fs, cwd: "/" }))
            .toEqual({ exitCode: 0, stderr: "", stdout: `${count};`.repeat(count) });
    }
    let changed = false;
    await expect(runIdentifyCli(["-ping", "/in.miff"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) { changed = true; await writeFuseFile(fs, "/in.miff", sequence(4)); }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
});
