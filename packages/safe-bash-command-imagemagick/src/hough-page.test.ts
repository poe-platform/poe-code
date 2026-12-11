import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 resets both Hough rasters to page 0x0+0+0.

    it.each([
        { page: [], flatten: false, accumulator: false },
        { page: [], flatten: true, accumulator: false },
        { page: ["-repage", "6x5+1+2"], flatten: false, accumulator: false },
        { page: ["-repage", "6x5+1+2"], flatten: true, accumulator: false },
        { page: ["-repage", "6x5-1-2"], flatten: false, accumulator: false },
        { page: ["-repage", "6x5-1-2"], flatten: true, accumulator: false },
        { page: ["-repage", "6x5+1+2"], flatten: false, accumulator: true },
    ])(`resets Hough pages via sync: $page flatten=$flatten accumulator=$accumulator`, async ({ page, flatten, accumulator }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "3x2", "xc:black", ...page, "-background", "black",
            ...(accumulator ? ["-define", "hough-lines:accumulator=true"] : []), "-hough-lines", "1x1+3",
            ...(flatten ? ["-flatten", "-write", "/out.png"] : []), "-format", "%wx%h|%g;", "info:"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(flatten
            ? "3x2|3x2+0+0;" : `3x2|0x0+0+0;${accumulator ? "180x4|0x0+0+0;" : ""}`);
        if (flatten) {
            const output = decodeImage(files.get("/out.png")!);
            expect([output.width, output.height]).toEqual([3, 2]);
            expect([...output.data]).toEqual(Array.from({ length: 6 }, () => [0, 0, 0, 255]).flat());
        }
    });
