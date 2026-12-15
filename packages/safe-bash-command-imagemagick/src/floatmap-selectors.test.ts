import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-37 Q16-HDRI results for adjacent grayscale frames.
const selections = [
    ["", "0/2:2x1;1/2:1x2;"],
    ["[0]", "0/1:2x1;"],
    ["[1]", "1/1:1x2;"],
    ["[0-1]", "0/2:2x1;1/2:1x2;"],
    ["[1,0,1]", "1/3:1x2;0/3:2x1;1/3:1x2;"],
    ["[1-0]", "1/2:1x2;0/2:2x1;"]
] as const;

for (const format of ["pfm", "phm"] as const) {
    const bytes = Buffer.from(format === "pfm"
        ? "50660a3220310a312e300a000000003f80000050660a3120320a312e300a3e8000003f400000"
        : "50680a3220310a312e300a00003c0050680a3120320a312e300a34003a00", "hex");
    const path = `/in.${format}`;

    for (const sync of [false, true]) for (const ping of [false, true]) {
        it(`selects ${format} scenes from files and stdin (sync=${sync}, ping=${ping})`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, path, bytes);
            const files = new Map([[path, bytes]]), original = Buffer.from(bytes);
            for (const input of [path, `${format}:-`]) for (const [selector, stdout] of selections) {
                const args = [...(ping ? ["-ping"] : []), "-format", "%s/%n:%wx%h;", input + selector];
                const result = sync ? runIdentifyCliSync(args, files, bytes)
                    : await runIdentifyCli(args, { filesystem: fs, cwd: "/" }, bytes);
                expect(result, input + selector).toEqual({ exitCode: 0, stderr: "", stdout });
            }
            for (const input of [path, `${format}:-`]) {
                const args = [...(ping ? ["-ping"] : []), "-format", "%s/%n:%wx%h;", input + "[2]"];
                const result = sync ? runIdentifyCliSync(args, files, bytes)
                    : await runIdentifyCli(args, { filesystem: fs, cwd: "/" }, bytes);
                expect(result.exitCode).toBe(1);
                expect(result.stdout).toBe("");
                expect(result.stderr).toContain("invalid image index 2");
            }
            expect(bytes).toEqual(original);
            expect(files.get(path)).toEqual(original);
            expect(await readFuseFile(fs, path)).toEqual(new Uint8Array(original));
        });
    }

    it(`preserves ${format} magick INFO selection`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, path, bytes);
        const args = [path + "[1,0,1]", "-format", "%s/%n:%wx%h;", "info:"];
        const expected = { exitCode: 0, stderr: "", stdout: "1/3:1x2;2/3:2x1;3/3:1x2;" };
        expect(runMagickCliSync(args, new Map([[path, bytes]]))).toEqual(expected);
        expect(await runMagickCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    });

    it(`counts ${format} scenes with bounded header reads on the same input`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const magic = format === "pfm" ? "Pf" : "Ph", sampleBytes = format === "pfm" ? 4 : 2;
        const large = Buffer.concat([
            Buffer.from(`${magic}\n512 256\n1.0\n`), Buffer.alloc(512 * 256 * sampleBytes),
            Buffer.from(`${magic}\n256 512\n1.0\n`), Buffer.alloc(256 * 512 * sampleBytes)
        ]);
        await writeFuseFile(fs, path, large);
        const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
        const charges: number[] = [];
        expect(await runIdentifyCli(["-ping", "-format", "%s/%n:%wx%h;", path + "[1,0,1]"], {
            filesystem: fs, cwd: "/", inputBudget: { check(size) { charges.push(size); } }
        })).toEqual({ exitCode: 0, stderr: "", stdout: "1/3:256x512;0/3:512x256;1/3:256x512;" });
        expect(read.mock.calls.every(call => call[3] <= 4096)).toBe(true);
        expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(large.length / 4);
        expect(open).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
        expect(charges).toEqual([large.length]);
        expect(await readFuseFile(fs, path)).toEqual(new Uint8Array(large));
    });
}
