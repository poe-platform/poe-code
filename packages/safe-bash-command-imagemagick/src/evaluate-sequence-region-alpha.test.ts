import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a region leaves a zero-filled write mask after Mean.

    it.each([
        { name: "retained region mask", before: ["-region", "1x1+1+0"], after: [], hex: "9f9f6f009f9f6f009f9f6f00" },
        { name: "removed write mask", before: ["-region", "1x1+1+0"], after: ["+write-mask"], hex: "9f9f6fff9f9f6fff9f9f6fff" },
        { name: "no region", before: [], after: [], hex: "9f9f6fff9f9f6fff9f9f6fff" },
    ])(`sync: $name`, async ({ before, after, hex }) => {

        const args = ["-size", "3x1", "xc:#802040", "xc:#40a0e0", ...before,
            "-evaluate-sequence", "mean", ...after, "-negate", "-depth", "8", "rgba:-"];
        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
