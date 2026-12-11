import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Gray is above 19352 before integer output rounding.

    it.each([
        { operations: ["-type", "Palette", "-threshold", "19352"], depth: "8", expected: "ff" },
        { operations: ["-type", "PaletteAlpha", "-threshold", "19352"], depth: "8", expected: "ff" },
        { operations: ["-threshold", "19352"], depth: "8", expected: "ff" },
        { operations: ["-colors", "3", "-threshold", "19352"], depth: "8", expected: "ff" },
        { operations: ["-type", "Palette"], depth: "16", expected: "4b98" },
        { operations: ["-type", "PaletteAlpha"], depth: "16", expected: "4b98" },
    ])(`sync: retains fractional Gray through $operations at depth $depth`, async ({ operations, depth, expected }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["out", keep]]);

        const argv = ["xc:#804020", "-colorspace", "Gray", "+dither", "-channel", "R", ...operations, "-separate", "+channel", "-depth", depth, "-endian", "MSB", "gray:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
