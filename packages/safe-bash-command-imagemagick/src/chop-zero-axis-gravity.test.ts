import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";

import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-37 uses the virtual page extent for zero axes during gravity adjustment.
// Recorded 5x4 RGBA16 samples include transparent and partially transparent pixels.
const samples = Buffer.from("00fb014c009500003298087f19aa000164350fb232bf400095d216e54bd48000c76f1e1864e9bfff0a5024f30d6240003bed2c26267780006d8a33593f8cbfff9f273a8c58a1ffffd0c441bf71b6000013a5489a1a2fbfff45424fcd3344ffff76df57004c590000a87c5e33656e0001da1965667e8340001cfa6c4126fc00004e9773744011000180347aa759264000b1d181da723b8000e36e890d8b50bfff", "hex");
const input = Buffer.concat([Buffer.from("P7\nWIDTH 5\nHEIGHT 4\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), samples]);
const original = Array.from({ length: 20 }, (_, i) => i + 1);

for (const mode of ["sync", "retained"] as const) {
    it.each([
        ["5x4+0+0", "SouthEast", "2x0+0+1", "5x4 5x4+0+0", original, true],
        ["5x4+0+0", "SouthEast", "0x1+1+0", "5x4 5x4+0+0", original, true],
        ["5x4+0+0", "SouthEast", "2x0+0+0", "3x4 3x4+0+0", [1, 2, 3, 6, 7, 8, 11, 12, 13, 16, 17, 18], false],
        ["5x4+0+0", "SouthEast", "0x1+0+0", "5x3 5x3+0+0", original.slice(0, 15), false],
        ["5x4+0+0", "NorthWest", "2x0+0+1", "3x4 3x4+0+0", [3, 4, 5, 8, 9, 10, 13, 14, 15, 18, 19, 20], false],
        ["5x4+0+0", "NorthWest", "0x1+1+0", "5x3 5x3+0+0", original.slice(5), false],
        ["5x4+0+0", "Center", "2x0+0+0", "3x4 3x4+0+0", [1, 4, 5, 6, 9, 10, 11, 14, 15, 16, 19, 20], false],
        ["5x4+0+0", "Center", "0x1+0+0", "5x3 5x3+0+0", [...original.slice(0, 5), ...original.slice(10)], false],
        ["9x8+3+2", "Center", "2x0+0+0", "5x4 9x8+3+2", original, true],
        ["9x8+3+2", "Center", "0x1+0+0", "5x4 9x8+3+2", original, true],
        ["9x8+3+2", "Center", "2x0+0+2", "3x4 5x8+2+1", [1, 4, 5, 6, 9, 10, 11, 14, 15, 16, 19, 20], false],
        ["9x8+2-1", "Center", "0x2+2+0", "5x2 9x4+1-1", [...original.slice(0, 5), ...original.slice(15)], false],
        ["4x3+2-1", "Center", "0x2-1+0", "5x2 4x2+1-1", [...original.slice(0, 5), ...original.slice(15)], false],
        ["4x3+2-1", "Center", "2x0+0-1", "3x4 2x3+1-1", [1, 4, 5, 6, 9, 10, 11, 14, 15, 16, 19, 20], false],
        ["4x3+2-1", "SouthEast", "2x0+0+0", "3x4 2x3+1-1", [1, 2, 3, 6, 7, 8, 11, 12, 13, 16, 17, 18], false],
        ["", "Center", "0x2+2+0", "5x2 0x0+0+0", [...original.slice(0, 5), ...original.slice(15)], false],
        ["", "Center", "2x0+0+2", "3x4 0x0+0+0", [1, 4, 5, 6, 9, 10, 11, 14, 15, 16, 19, 20], false],
        ["9x8+3+2", "Center", "2x0+0+4", "3x4 5x8+2+1", [1, 4, 5, 6, 9, 10, 11, 14, 15, 16, 19, 20], false],
        ["5x4+0+0", "SouthEast", "2x1+0+1", "3x3 3x3+0+0", [1, 2, 3, 6, 7, 8, 16, 17, 18], false],
        ["9x8+3+2", "Center", "2x1+0+1", "3x3 5x6+2+1", [1, 4, 5, 6, 9, 10, 16, 19, 20], false],
    ] as const)(`chops page %s with %s gravity and %s (${mode})`, async (page, gravity, geometry, expectedPage, values, warns) => {
        const files = new Map([["/input.pam", input]]);
        const args = ["/input.pam", "-repage", page || "9x8+2-1", ...(page ? [] : ["+repage"]),
            "-gravity", gravity, "-chop", geometry, "-depth", "16", "-endian", "MSB",
            "-write", "RGBA:/out.raw", "-format", "%wx%h %g", "info:/out.meta"];
        const filesystem = mode === "retained" ? createMemoryFuseFileSystem() : undefined;
        if (filesystem) {
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/input.pam", input);
        }
        const result = filesystem ? await runMagickCli(args, { filesystem, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe(warns ? `magick: geometry does not contain image '${geometry}'\n` : "");
        const pixels = filesystem ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        const metadata = filesystem ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
        expect(new TextDecoder().decode(metadata)).toBe(expectedPage);
        expect(pixels).toEqual(new Uint8Array(Buffer.concat(values.map(value => samples.subarray((value - 1) * 8, value * 8)))));
    });
}
