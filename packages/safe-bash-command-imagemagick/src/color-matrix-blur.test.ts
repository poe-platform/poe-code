import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA16 big-endian output.

    it.each([
        { matrix: "Blur:2x1+90", expected: "016643e5625671d60b0494e16fe4dad3" },
        { matrix: "Blur:2x1+270", expected: "016643e5625671d60b0494e16fe4dad3" },
        { matrix: "Blur:2x1+0", expected: "3a3b3e3e59597070413168682929cfcf" },
        { matrix: "Blur:2x1+45", expected: "3a3b3e3e59597070413168682929cfcf" },
        { matrix: "Blur:2x1+180", expected: "3a3b3e3e59597070413168682929cfcf" },
        { matrix: "Blur:2x1-90", expected: "016643e5625671d60b0494e16fe4dad3" },
        { matrix: "Blur:2x1+450", expected: "016643e5625671d60b0494e16fe4dad3" },
    ])(`sync: applies the rotated $matrix color matrix`, async ({ matrix, expected }) => {
        const argv = ["xc:#173e5970", "xc:#b56829cf", "+append", "-color-matrix", matrix, "-depth", "16", "-endian", "MSB", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode, result.stderr).toBe(0);
        expect(Buffer.from(result.stdoutBytes ?? result.stdout).toString("hex")).toBe(expected);
        expect(result.stderr).toBe("");
    });
