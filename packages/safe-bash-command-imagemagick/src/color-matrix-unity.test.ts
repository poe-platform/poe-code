import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw big-endian RGBA16 output.

    it.each([
        { kernel: "Unity:50%", expected: "ffff3e3e59597070ffff68682929cfcf" },
        { kernel: "Unity:50", expected: "ffff3e3e59597070ffff68682929cfcf" },
        { kernel: "Unity:bad", expected: "17173e3e59597070b5b568682929cfcf" },
        { kernel: "Unity", expected: "17173e3e59597070b5b568682929cfcf" },
        { kernel: "Unity:0.5", expected: "0b8c3e3e595970705adb68682929cfcf" },
        { kernel: "Unity:0", expected: "00003e3e59597070000068682929cfcf" },
    ])(`sync: resolves the $kernel coefficient`, async ({ kernel, expected }) => {
        const argv = ["xc:#173e5970", "xc:#b56829cf", "+append", "-color-matrix", kernel,
            "-depth", "16", "-endian", "MSB", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode, result.stderr).toBe(0);
        expect(Buffer.from(result.stdoutBytes ?? result.stdout).toString("hex")).toBe(expected);
        expect(result.stderr).toBe("");
    });
