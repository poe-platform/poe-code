import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

    it.each([
        { alpha: "Discrete", expected: "c0908484" },
        { alpha: "Activate", expected: "c0908484" },
        { alpha: "Deactivate", expected: "c0908404" },
    ])(`sync: honors $alpha source alpha in polynomial terms`, async ({ alpha, expected }) => {

        const args = ["-respect-parentheses", "(", "xc:#80402020", ")",
            "(", "xc:#2080c0c0", "-alpha", alpha, ")",
            "-poly", "1,2 0.5,0", "-depth", "8", "rgba:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
