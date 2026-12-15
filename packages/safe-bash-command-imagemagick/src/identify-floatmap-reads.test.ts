import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli } from "./index.js";

function sequence(count: number, format: "pfm" | "phm") {
    return Buffer.concat(Array.from({ length: count }, (_, page) => {
        const gray = page % 2 === 0, width = 32 + page % 5, height = 24 + page % 7;
        const magic = format === "pfm" ? gray ? "Pf" : "PF" : gray ? "Ph" : "PH";
        const header = `${magic}\n#frame ${page}\n${width} ${height}\n${page % 3 ? "-2.0" : "1.0"}\n`;
        // Raster contents must never be mistaken for the next header.
        const raster = Buffer.alloc(width * height * (gray ? 1 : 3) * (format === "pfm" ? 4 : 2));
        raster.set(Buffer.from(`${magic}\n1 1\n-1.0\n`));
        return Buffer.concat([Buffer.from(header), raster]);
    }));
}

for (const format of ["pfm", "phm"] as const) {
    it.each([10, 100, 200])(`enumerates %i ${format} frames with linear source reads`, async count => {
        const bytes = sequence(count, format), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, `/in.${format}`, bytes);
        const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
        const charges: number[] = [];
        const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n %m %c;", `/in.${format}`], {
            filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
        });
        expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, page) =>
            `${page} ${32 + page % 5} ${24 + page % 7} ${count} ${format.toUpperCase()} frame ${page}\n;`).join("") });
        expect(read.mock.calls.length).toBeLessThanOrEqual(count * 4 + 12);
        expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual((count * 4 + 12) * 4096);
        expect(open).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
        expect(charges).toEqual([bytes.length]);
        expect(Buffer.from(await readFuseFile(fs, `/in.${format}`)).equals(bytes)).toBe(true);
    });

    it.each(["read", "output"])(`releases the owned ${format} input on %s cancellation`, async phase => {
        const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel floatmap");
        onTestFinished(() => fs.destroy());
        const bytes = sequence(20, format);
        await writeFuseFile(fs, `/in.${format}`, bytes);
        const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
        if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
            const result = await original(...args);
            if (args[2] > 4096n) controller.abort(reason);
            return result;
        });
        await expect(runIdentifyCli(["-ping", `/in.${format}`], { filesystem: fs, cwd: "/", stdout: { async write() {
            if (phase === "output") controller.abort(reason);
        } } }, undefined, controller.signal)).rejects.toBe(reason);
        expect(open).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
        expect(Buffer.from(await readFuseFile(fs, `/in.${format}`)).equals(bytes)).toBe(true);
    });

    it(`scopes the ${format} index to the owned input and verifies its revision`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const count of [2, 3]) {
            await writeFuseFile(fs, `/in.${format}`, sequence(count, format));
            expect(await runIdentifyCli(["-ping", "-format", "%n;", `/in.${format}`], { filesystem: fs, cwd: "/" }))
                .toEqual({ exitCode: 0, stderr: "", stdout: `${count};`.repeat(count) });
        }
        let changed = false;
        const release = vi.spyOn(fs, "release");
        await expect(runIdentifyCli(["-ping", `/in.${format}`], { filesystem: fs, cwd: "/", stdout: { async write() {
            if (!changed) { changed = true; await writeFuseFile(fs, `/in.${format}`, sequence(4, format)); }
        } } })).rejects.toMatchObject({ code: "EAGAIN" });
        expect(release).toHaveBeenCalled();
    });
}

it.each(["pfm", "phm"] as const)("releases %s input after a truncated later raster or input limit", async format => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = sequence(3, format).subarray(0, -1);
    await writeFuseFile(fs, `/in.${format}`, bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = await runIdentifyCli(["-ping", `/in.${format}`], { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Truncated ${format.toUpperCase()} raster`);
    const reason = new Error("input budget exceeded");
    await expect(runIdentifyCli(["-ping", `/in.${format}`], { filesystem: fs, cwd: "/", inputBudget: { check() { throw reason; } } })).rejects.toBe(reason);
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
    expect(Buffer.from(await readFuseFile(fs, `/in.${format}`)).equals(bytes)).toBe(true);
});
