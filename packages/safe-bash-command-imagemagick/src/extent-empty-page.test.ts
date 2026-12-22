import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import fixtures from "./extent-empty-page-fixtures.json" with { type: "json" };
import { runMagickCli, runMagickCliSync } from "./index.js";

    // ImageMagick 7.1.2-37: empty axes retain raster size but use page dimensions for gravity.
    it.each([
        ["x2", "8x6+2-1", "Center", 3, "ffffffffffff010203ffffffffffff0a0b0c"],
        ["2x", "8x6+2-1", "Center", 2, "ffffffffffffffffffffffff"],
        ["0x2", "8x6+2-1", "Center", 3, "ffffffffffff010203ffffffffffff0a0b0c"],
        ["2x0", "8x6+2-1", "Center", 2, "ffffffffffffffffffffffff"],
        ["x2", "8x6+2-1", "NorthWest", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["3x2", "8x6+2-1", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["x2", "", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["0x2", "", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["2x", "", "Center", 2, "0102030405060a0b0c0d0e0f"],
        ["2x0", "", "Center", 2, "0102030405060a0b0c0d0e0f"],
        ["x2", "4x3+2-1", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["x2+1+0", "4x3+2-1", "Center", 3, "0102030405060708090a0b0c0d0e0f101112"],
        ["0x100%", "8x6+2-1", "Center", 3, "ffffffffffff010203ffffffffffff0a0b0c"],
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

// Compact native recordings cover fractional alpha, signed offsets, and pages
// smaller than the raster, through both the buffered and retained renderers.
for (const retained of [false, true]) {
    it.each(fixtures.cases)(`matches 7.1.2-37 extent $geometry on $page with $gravity/$background (retained=${retained})`, async ({ geometry, page, gravity, background, rgba, metadata }) => {
        const input = Buffer.from(fixtures.input, "hex");
        const files = new Map<string, Uint8Array>([["/input.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) await writeFuseFile(filesystem, "/input.pam", input);
        const args = ["/input.pam", "-repage", page, "-background", background,
            "-gravity", gravity, "-extent", geometry, "-depth", "16", "-endian", "MSB",
            "-write", "RGBA:/out.raw", "-format", "%w %h %g", "info:/out.meta"];
        const result = await runMagickCli(args, retained ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const pixels = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        const meta = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(pixels).toString("hex")).toBe(rgba);
        expect(new TextDecoder().decode(meta)).toBe(metadata);
    });
}
