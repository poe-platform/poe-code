import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2 Q16-HDRI, row-major depth-8 RGB.
const cases = [
    { page: ["-repage", "8x7+2+1"], angle: "180", expected: "8090a0a090a09090a0102030708090405060" },
    { page: ["-repage", "8x7+2+1"], angle: "90", expected: "787c8c787c8c787c8c687080687080687080" },
    { page: ["+repage"], angle: "180", expected: "a090a09090a08090a0708090405060102030" },
    { page: ["-repage", "8x7+2+1"], angle: "0", expected: "1020304050607080908090a09090a0a090a0" },
    { page: ["-repage", "8x7-2-1"], angle: "90", expected: "687080687080687080586474586474586474" },
    { page: ["-repage", "8x7"], angle: "180", expected: "a090a09090a08090a0708090405060102030" },
    { page: ["-repage", "8x7+2+1"], angle: "1,180", expected: "8090a0a090a09090a0102030708090405060" },
    { page: ["-repage", "8x7+2+1"], angle: "1.5,1,180", expected: "a090a09090a08090a0708090405060102030" },
];

    it.each(cases)(`sync: SRT $angle with page $page matches native`, async ({ page, angle, expected }) => {
        const argv = ["xc:#102030", "xc:#405060", "xc:#708090", "+append",
            "(", "xc:#8090a0", "xc:#9090a0", "xc:#a090a0", "+append", ")", "-append",
            ...page, "-filter", "point", "-virtual-pixel", "tile", "-distort", "SRT", angle,
            "-depth", "8", "rgb:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
