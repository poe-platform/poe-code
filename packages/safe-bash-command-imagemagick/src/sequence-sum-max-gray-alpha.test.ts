import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete RGBA8 pixels from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { gray: true, operation: "Sum", expected: "73c73846" },
        { gray: true, operation: "Max", expected: "4a7d3846" },
        { gray: true, operation: "Mean", expected: "3a641c23" },
        { gray: false, operation: "Sum", expected: "73c782c8" },
    ])(`sync: Gray=$gray $operation preserves native channel contributions`, async ({ gray, operation, expected }) => {

        const args = ["(", "xc:#4a4a4a82", ...(gray ? ["-colorspace", "Gray"] : []), ")",
            "xc:#297d3846", "-evaluate-sequence", operation, "-depth", "8", "rgba:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
