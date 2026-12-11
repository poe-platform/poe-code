import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI output, including stored alpha after reactivation.
const cases = [
    { alpha: "Discrete", sepia: false, expected: "20406040a08050c0" },
    { alpha: "Discrete", sepia: true, expected: "66000000fff23dff" },
    { alpha: "Deactivate", sepia: true, expected: "66000040fff23dc0" },
    { alpha: "On", sepia: true, expected: "66000000fff23dff" },
    { alpha: "Off", sepia: true, expected: "66000000fff23d00" },
];

    it.each(cases)(`sync: alpha $alpha with sepia=$sepia`, async ({ alpha, sepia, expected }) => {
        const argv = ["xc:#20406040", "xc:#a08050c0", "+append", "-alpha", alpha,
            ...(sepia ? ["-sepia-tone", "80%"] : []), "-alpha", "activate", "-colorspace", "sRGB", "-depth", "8",
            `rgba:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
