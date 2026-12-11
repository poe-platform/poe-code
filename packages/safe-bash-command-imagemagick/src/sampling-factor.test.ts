import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";

function sampling(bytes: Uint8Array): number[] {
    for (let at = 2; at < bytes.length;) {
        const marker = bytes[at + 1], length = bytes[at + 2]! * 256 + bytes[at + 3]!;
        if (marker === 0xc0) return [bytes[at + 11]!, bytes[at + 14]!, bytes[at + 17]!];
        at += length + 2;
    }
    throw new Error("Missing JPEG frame");
}

for (const retained of [false, true]) {
    it.each([["2x2", 0x22], ["2x1", 0x21], ["1x2", 0x12], ["1x1", 0x11], ["2x2,1x1,1x1", 0x22], ["4:2:0", 0x22]] as const)(`writes %s JPEG sampling, retained=${retained}`, async (factor, expected) => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();
        const result = await runConvertCli(["-size", "19x17", "xc:#356acb", "-sampling-factor", factor, "-quality", "90", "-write", "copy.jpg", "out.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        for (const path of ["copy.jpg", "out.jpg"]) {
            const bytes = retained ? await readFuseFile(fs, `/${path}`) : files.get(path)!;
            expect(sampling(bytes)).toEqual([expected, 0x11, 0x11]);
            const image = decodeImage(bytes);
            expect([image.width, image.height]).toEqual([19, 17]);
            for (let i = 0; i < image.data.length; i++) expect(Math.abs(image.data[i]! - [53, 106, 203, 255][i % 4]!)).toBeLessThanOrEqual(3);
        }
    });
}

for (const retained of [false, true]) {
    it(`captures sampling for each write and resets it, retained=${retained}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();
        const result = await runConvertCli(["-size", "8x8", "xc:red", "-quality", "75", "-sampling-factor", "1x1", "-write", "copy.jpg", "+sampling-factor", "out.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(sampling(retained ? await readFuseFile(fs, "/copy.jpg") : files.get("copy.jpg")!)).toEqual([0x11, 0x11, 0x11]);
        expect(sampling(retained ? await readFuseFile(fs, "/out.jpg") : files.get("out.jpg")!)).toEqual([0x22, 0x11, 0x11]);
    });
    it.each(["0x2", "5x1", "4x4", "2x2,3x1,1x1", "invalid"])(`rejects invalid sampling %s, retained=${retained}`, async factor => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();
        const result = runConvertCli(["xc:red", "-sampling-factor", factor, "out.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
        if (retained) {
            expect(await result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Invalid JPEG sampling factor") });
            await expect(readFuseFile(fs, "/out.jpg")).rejects.toThrow();
        } else {
            expect(await result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Invalid JPEG sampling factor") });
            expect(files.has("out.jpg")).toBe(false);
        }
    });
}
