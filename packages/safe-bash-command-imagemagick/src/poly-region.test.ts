import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: polynomial reduction clears region coverage,
// retaining the zero-filled mask channel until +region removes it.

    it.each([
        { name: "active region", before: ["-region", "1x1+1+0"], after: [], expected: "9f9f6f009f9f6f009f9f6f00" },
        { name: "explicitly cleared region", before: ["-region", "1x1+1+0"], after: ["+region"], expected: "9f9f6fff9f9f6fff9f9f6fff" },
        { name: "no region", before: [], after: [], expected: "9f9f6fff9f9f6fff9f9f6fff" },
    ])(`sync: negates the whole polynomial result with $name`, async ({ before, after, expected }) => {

        const args = ["-size", "3x1", "xc:#802040", "xc:#40a0e0", ...before,
            "-poly", ".5,1,.5,1", ...after, "-negate", "-depth", "8", "rgba:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
