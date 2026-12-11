import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35: text coefficients are zero; numeric suffixes
// and a trailing comma invalidate the kernel before the destination is written.

    it.each([
        { matrix: "3x3:0 1 0 0 bogus 1 1 0 0", expected: [95, 163, 32, 128] },
        { matrix: "3x3:0 1 0 0 0 1 1 0 0", expected: [95, 163, 32, 128] },
        { matrix: "3x3:0 1 0 0 0.5 1 1 0 0", expected: [95, 211, 32, 128] },
        { matrix: "3x3:0,1,0,0,bogus,1,1,0,0", expected: [95, 163, 32, 128] },
        { matrix: "3x3:0 1 0 0 1foo 1 1 0 0", expected: undefined },
        { matrix: "3x3:0 1 0 0 0foo 1 1 0 0", expected: undefined },
        { matrix: "3x3:1 0 0 0 1 0 0 0 1,", expected: undefined },
        { matrix: "3x3:1 0 0 0 1 0 0 0 1, \n", expected: undefined },
    ])(`sync: validates color-matrix coefficients in $matrix`, async ({ matrix, expected }) => {
        const input = await sharp(new Uint8Array([32, 95, 163, 128]), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.png", input], ["/out.png", keep]]);

        const args = ["/in.png", "-color-matrix", matrix, "PNG32:/out.png"];

        const result = runConvertCliSync(args, files);
        const output = files.get("/out.png")!;
        const diagnostic = result.stderr;
        if (expected === undefined) {
            expect(result.exitCode).toBe(1);
            expect(diagnostic).toContain("Invalid color matrix");
            expect(output).toEqual(keep);
        } else {
            expect(result.exitCode).toBe(0);
            expect([...decodeImage(output).data]).toEqual(expected);
        }
    });
