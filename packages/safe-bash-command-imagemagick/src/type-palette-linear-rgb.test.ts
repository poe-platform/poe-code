import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference values.

    for (const type of ["Palette", "PaletteAlpha"]) {
        it.each([
            { name: "linear colorspace", linear: true, output: ["-format", "%[colorspace]", "info:out"], expected: "RGB", info: true },
            { name: "linear 16-bit red", linear: true, output: ["-channel", "R", "-separate", "+channel", "-depth", "16", "-endian", "MSB", "gray:out"], expected: "3742" },
            { name: "linear red threshold", linear: true, output: ["-channel", "R", "-threshold", "19352", "-separate", "+channel", "-depth", "8", "gray:out"], expected: "00" },
            { name: "sRGB colorspace", linear: false, output: ["-format", "%[colorspace]", "info:out"], expected: "sRGB", info: true },
            { name: "sRGB 16-bit red", linear: false, output: ["-channel", "R", "-separate", "+channel", "-depth", "16", "-endian", "MSB", "gray:out"], expected: "8080" },
        ])(`sync: ${type} preserves $name`, async ({ linear, output, expected, info }) => {

            const files = new Map<string, Uint8Array>();
            const argv = [type === "Palette" ? "xc:#804020" : "xc:#80402080", ...(linear ? ["-colorspace", "RGB"] : []), "+dither", "-type", type, ...output];

            const result = runMagickCliSync(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const bytes = files.get("out")!;
            expect(Buffer.from(bytes).toString(info ? "utf8" : "hex")).toBe(expected);
        });
    }
