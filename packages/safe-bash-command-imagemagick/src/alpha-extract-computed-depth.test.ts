import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete big-endian output from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { operation: ["-gamma", "2"], extraction: ["-alpha", "extract"], format: "gray", expected: "b55f" },
        { operation: ["-level", "10%,85%"], extraction: ["-alpha", "extract"], format: "gray", expected: "8933" },
        { operation: ["-sigmoidal-contrast", "5x50%"], extraction: ["-alpha", "extract"], format: "gray", expected: "80bd" },
        { operation: ["-gamma", "2"], extraction: [], format: "rgba", expected: "818181818181b55f" },
        { operation: ["-gamma", "2"], extraction: ["-channel", "A", "-separate", "+channel"], format: "gray", expected: "b55f" },
        { operation: [], extraction: ["-alpha", "extract"], format: "gray", expected: "8080" },
    ])(`sync: $operation then $extraction to $format`, async ({ operation, extraction, format, expected }) => {
        const argv = ["xc:#81818180", "-channel", "A", ...operation, "+channel", ...extraction,
            "-depth", "16", "-endian", "MSB", `${format}:-`];

        const files = new Map<string, Uint8Array>();
        const chunks: Uint8Array[] = [];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
