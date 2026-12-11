import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI keeps the source color channels after alpha extraction.

    it.each([
        { space: "sRGB", extract: true, raw: false, expected: "sRGB|srgb  3.0" },
        { space: "HSL", extract: true, raw: false, expected: "HSL|hsl  3.0" },
        { space: "CMYK", extract: true, raw: false, expected: "CMYK|cmyk  4.0" },
        { space: "sRGB", extract: true, raw: true, expected: "60" },
        { space: "sRGB", extract: false, raw: false, expected: "sRGB|srgba 4.0" },
    ])(`sync: $space, extract=$extract, raw=$raw`, async ({ space, extract, raw, expected }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const argv = ["xc:#80382060", "-colorspace", space, ...(extract ? ["-alpha", "extract"] : []),
            ...(raw ? ["-depth", "8", "gray:out"] : ["-format", "%[colorspace]|%[channels]", "info:out"])];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString(raw ? "hex" : "utf8")).toBe(expected);
    });
