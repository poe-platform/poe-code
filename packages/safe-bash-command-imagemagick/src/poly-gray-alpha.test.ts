import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reads the GrayAlpha storage slots in mixed sequences.

    it.each([
        ["c0", "80c00000"],
        ["20", "80200000"],
        ["80", "80800000"],
    ])(`sync: reads grayscale alpha %s into the green polynomial slot`, async (alpha, expected) => {

        // The second image affects the output layout even without a polynomial term.
        const args = ["(", `xc:#808080${alpha}`, "-colorspace", "Gray", ")", "xc:#20406080",
            "-poly", "1,1", "-depth", "8", "rgba:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
