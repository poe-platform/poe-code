import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    // Native ImageMagick 7: empty axes retain raster size but use page dimensions for gravity.
    it.each([
        ["x2", "8x6+2-1", "Center", 3, "ffffffffffffffffffffffffffffffffffff"],
        ["2x", "8x6+2-1", "Center", 2, "ffffffffffffffffffffffff"],
        ["0x2", "8x6+2-1", "Center", 3, "ffffffffffffffffffffffffffffffffffff"],
        ["2x0", "8x6+2-1", "Center", 2, "ffffffffffffffffffffffff"],
        ["x2", "8x6+2-1", "NorthWest", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["3x2", "8x6+2-1", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["x2", "", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["x2", "4x3+2-1", "Center", 3, "ffffffffffff010203ffffffffffff0a0b0c"],
        ["x2+1+0", "4x3+2-1", "Center", 3, "ffffff010203040506ffffff0a0b0c0d0e0f"],
        ["0x100%", "8x6+2-1", "Center", 3, "ffffffffffffffffffffffffffffffffffff"],
        ["100x0%", "8x6+2-1", "Center", 3, "ffffffffffffffffffffffffffffffffffff"],
        ["x100%", "8x6+2-1", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
    ] as const)(`places extent %s on page %s with %s gravity (sync)`, async (geometry, page, gravity, width, hex) => {
        const input = Uint8Array.from({ length: 18 }, (_, i) => i + 1);
        const files = new Map([["/in.rgb", input]]);

        const args = ["-size", "3x2", "-depth", "8", "rgb:/in.rgb",
            ...(page ? ["-repage", page] : []), "-gravity", gravity, "-extent", geometry,
            "-write", "rgb:/out.rgb", "-format", "%wx%h|%g;", "info:"];
        let stdout = "", stderr = "";
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stderr).toBe("");
        expect(stdout).toBe(`${width}x2|${page ? (width === 2 ? "5x6+1-1" : page) : `${width}x2+0+0`};`);
        const output = files.get("/out.rgb")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
