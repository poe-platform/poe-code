import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: explicit SRT centers use virtual-page coordinates.

it.each([
    { page: "8x7+2+1", srt: "2,1,90", expected: "4x5|11x18-1+0" },
    { page: "8x7+2+1", srt: "2,1,1,90", expected: "4x5|11x18-1+0" },
    { page: "8x7+2+1", srt: "2,1,1,1,90", expected: "4x5|11x18-1+0" },
    { page: "8x7+2+1", srt: "2,1,1,90,2,1", expected: "4x5|11x18-1+0" },
    { page: "8x7+2+1", srt: "2,1,1,1,90,2,1", expected: "4x5|11x18-1+0" },
    { page: undefined, srt: "2,1,90", expected: "4x5|4x5+0-2" },
    { page: "8x7+2+1", srt: "0", expected: "5x4|13x14+1+0" },
])(`sync: best-fit SRT $srt on page $page`, async ({ page, srt, expected }) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["-size", "3x2", "xc:red", ...(page ? ["-repage", page] : []),
        "-filter", "point", "-virtual-pixel", "tile", "+distort", "SRT", srt,
        "-format", "%wx%h|%g", "info:-"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(expected);
});
