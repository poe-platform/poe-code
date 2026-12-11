import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

    it.each([
        { secondChannel: "G", terms: "1,1", expected: "330000" },
        { secondChannel: "G", terms: "0,1,1,1", expected: "000000" },
        { secondChannel: "R", terms: "1,1", expected: "330000" },
        { secondChannel: "R", terms: "0,1,1,1", expected: "cc0000" },
    ])(`sync: uses source channels R/$secondChannel for polynomial $terms`, async ({ secondChannel, terms, expected }) => {

        const args = ["(", "xc:#336699", "-channel", "R", ")",
            "(", "xc:#cc8040", "-channel", secondChannel, ")",
            "-poly", terms, "+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
