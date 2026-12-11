import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: Copy stores alpha without enabling blending.

    it.each([
        { operators: ["-alpha", "Copy"], output: ["-format", "%[opaque]", "info:out"], expected: "True" },
        { operators: ["-alpha", "Copy", "-alpha", "Activate"], output: ["-format", "%[opaque]", "info:out"], expected: "False" },
        { operators: ["-alpha", "Copy", "-alpha", "On"], output: ["-format", "%[opaque]", "info:out"], expected: "True" },
        { operators: ["-alpha", "Copy", "-alpha", "extract"], output: ["-endian", "MSB", "-depth", "16", "gray:out"], expected: Uint8Array.of(0x57, 0x15) },
        { operators: [], output: ["-format", "%[opaque]", "info:out"], expected: "False" }
    ])(`sync: preserves native opacity after $operators`, async ({ operators, output, expected }) => {
        const argv = ["xc:#80502080", ...operators, ...output];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(bytes).toEqual(typeof expected === "string" ? new TextEncoder().encode(expected) : expected);
    });
