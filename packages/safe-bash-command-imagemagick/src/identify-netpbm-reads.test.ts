import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

function sequence(count: number, kind: string) {
    return Buffer.concat(Array.from({ length: count }, (_, page) => {
        const magic = kind === "mixed" ? page % 2 ? "P5" : "P6" : kind;
        const width = 32 + page % 5, height = 24 + page % 7, channels = magic === "P5" ? 1 : 3;
        const header = magic === "P7"
            ? `P7\n#frame ${page}\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n`
            : `${magic}\n#frame ${page}\n${width} ${height}\n255\n`;
        return Buffer.concat([Buffer.from(header), Buffer.alloc(width * height * channels, page % 256)]);
    }));
}

for (const kind of ["P5", "P6", "P7", "mixed"]) {
    it.each([10, 100, 200])(`enumerates %i ${kind} frames with linear source reads`, async count => {
        const bytes = sequence(count, kind), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pnm", bytes);
        const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
        const charges: number[] = [];
        const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n %m %c;", "/in.pnm"], {
            filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
        });
        const format = kind === "P5" ? "PGM" : kind === "P7" ? "PAM" : "PPM";
        expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, page) =>
            `${page} ${32 + page % 5} ${24 + page % 7} ${count} ${format} frame ${page}\n;`).join("") });
        expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) * 8 + 12);
        expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length * 8 + 8192);
        expect(open).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
        expect(charges).toEqual([bytes.length]);
        expect(await readFuseFile(fs, "/in.pnm")).toEqual(new Uint8Array(bytes));
    });

    it(`preserves ${kind} last, repeated and reversed selectors for files and stdin`, async () => {
        const bytes = sequence(20, kind), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pnm", bytes);
        for (const selector of ["[19]", "[19,0,2,19]", "[19-0]"]) {
            const args = ["-ping", "-format", "%s %w %h %n %m %c;", "/in.pnm" + selector];
            const expected = runIdentifyCliSync(args, new Map([["/in.pnm", bytes]]));
            expect(expected.exitCode, expected.stderr).toBe(0);
            expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
            expect(await runIdentifyCli([...args.slice(0, -1), "pnm:-" + selector], { filesystem: fs, cwd: "/" }, bytes)).toEqual(expected);
        }
    });
}

it.each(["read", "output"])("releases the owned Netpbm input on %s cancellation", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel Netpbm");
    onTestFinished(() => fs.destroy());
    const bytes = sequence(20, "P6");
    await writeFuseFile(fs, "/in.pnm", bytes);
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const result = await original(...args);
        if (args[2] > 4096n) controller.abort(reason);
        return result;
    });
    await expect(runIdentifyCli(["-ping", "/in.pnm"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/in.pnm")).toEqual(new Uint8Array(bytes));
});

it("scopes the Netpbm index to the owned input and verifies its revision", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const count of [2, 3]) {
        await writeFuseFile(fs, "/in.pnm", sequence(count, "P6"));
        expect(await runIdentifyCli(["-ping", "-format", "%n;", "/in.pnm"], { filesystem: fs, cwd: "/" }))
            .toEqual({ exitCode: 0, stderr: "", stdout: `${count};`.repeat(count) });
    }
    let changed = false;
    await expect(runIdentifyCli(["-ping", "/in.pnm"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) { changed = true; await writeFuseFile(fs, "/in.pnm", sequence(4, "P6")); }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
});

it.each([
    "P5\n2 1\n255\n\x00", "P6\n2 1\n255\n\x00", "P5\n0 1\n255\n", "P8\n1 1\n255\n",
    "P7\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n\x00", "P7\nWIDTH 1\n"
])("preserves invalid header and raster behavior and cleanup for %j", async tail => {
    const bytes = Buffer.concat([sequence(2, "P5"), Buffer.from(tail)]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pnm", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    for (const ping of [[], ["-ping"]]) {
        const args = [...ping, "-format", "%s %w %h %n %m;", "/in.pnm"];
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" }))
            .toEqual(runIdentifyCliSync(args, new Map([["/in.pnm", bytes]])));
    }
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
    expect(await readFuseFile(fs, "/in.pnm")).toEqual(new Uint8Array(bytes));
});
