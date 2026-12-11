import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI outputs.

    it.each([
        { input: "in.pgm", operations: ["-type", "Palette"], expected: "Gray|PseudoClass Gray " },
        { input: "in.pgm", operations: ["-type", "PaletteAlpha"], expected: "Gray|PseudoClass Gray Alpha" },
        { input: "xc:#666666", operations: ["-type", "Palette"], expected: "Gray|PseudoClass Gray " },
        { input: "xc:#666666", operations: ["-type", "Palette", "-channel", "G", "-evaluate", "set", "100%", "+channel"], expected: "666666ff", pixels: true },
        { input: "xc:#806020", operations: ["-type", "Palette"], expected: "sRGB|PseudoClass sRGB " },
        { input: "xc:#806020", operations: ["-type", "Palette", "-channel", "G", "-evaluate", "set", "100%", "+channel"], expected: "80ff20ff", pixels: true },
        { input: "xc:#666666", operations: ["-format", "%[colorspace]|%[channels]"], expected: "sRGB|srgb  3.0" },
    ])(`sync: $input $operations`, async ({ input, operations, expected, pixels }) => {
        const files = new Map([
            ["in.pgm", Buffer.concat([Buffer.from("P5\n6 5\n255\n"), Buffer.from(Array.from({ length: 30 }, (_, i) => i * 8))])],
            ["out", Buffer.from("KEEP")],
        ]);

        const argv = [input, "-format", "%[colorspace]|%r", ...operations, "-depth", "8", pixels ? "rgba:out" : "info:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString(pixels ? "hex" : "utf8")).toBe(expected);
    });
