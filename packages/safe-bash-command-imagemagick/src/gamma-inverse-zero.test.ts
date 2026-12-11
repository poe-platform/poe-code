import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, complete raw RGBA8 output.

    it.each([
        { options: ["+gamma", "0"], expected: "00000000" },
        { options: ["+gamma", "-0.0"], expected: "00000000" },
        { options: ["+gamma", "1e-13"], expected: "00000000" },
        { options: ["+gamma", "1e-12"], expected: "00000000" },
        { options: ["+gamma", "-1e-12"], expected: "00000000" },
        { options: ["+gamma", "1.0001e-12"], expected: "ff00ffff" },
        { options: ["-channel", "B", "+gamma", "0", "+channel"], expected: "ff000080" },
        { options: ["-channel", "B", "+gamma", "1e-12", "+channel"], expected: "ff000080" },
        { options: ["-channel", "B", "+gamma", "1e-10", "+channel"], expected: "ff00ff80" },
        { options: ["-channel", "A", "+gamma", "0", "+channel"], expected: "ff004000" },
        { options: ["-gamma", "0"], expected: "ff000000" },
        { options: ["+gamma", "1"], expected: "ff004080" },
    ])(`sync: matches native inverse gamma endpoints $options`, async ({ options, expected }) => {
        const argv = ["xc:#ff004080", ...options, "-depth", "8", "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(expected);
    });
