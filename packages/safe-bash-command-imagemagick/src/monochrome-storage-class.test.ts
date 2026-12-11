import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: monochrome is indexed Gray, even for one pixel.

    it.each([
        { name: "default dither metadata", operations: ["-monochrome"], output: ["-format", "%r|%[type]|%[colorspace]|%z", "info:/out"], expected: "PseudoClass Gray |Bilevel|Gray|16", encoding: "utf8" },
        { name: "disabled dither metadata", operations: ["+dither", "-monochrome"], output: ["-format", "%r|%[type]|%[colorspace]|%z", "info:/out"], expected: "PseudoClass Gray |Bilevel|Gray|16", encoding: "utf8" },
        { name: "Bilevel control", operations: ["-type", "Bilevel"], output: ["-format", "%r|%[type]|%[colorspace]|%z", "info:/out"], expected: "PseudoClass Gray |Bilevel|Gray|16", encoding: "utf8" },
        { name: "unchanged monochrome pixels", operations: ["-monochrome"], output: ["-depth", "8", "rgba:/out"], expected: "000000ff", encoding: "hex" }
    ] as const)(`sync: $name`, async ({ operations, output, expected, encoding }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:#204080", ...operations, ...output];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString(encoding)).toBe(expected);
    });
