import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: compose borders in the image's working colorspace.
// Xor uses straight color channels, normalized by the resulting alpha.

    it.each([
        { colorspace: "Lab", compose: "Copy", expected: "0091d6404080c0800091d640" },
        { colorspace: "Lab", compose: "Multiply", expected: "0091d640009fdea00091d640" },
        { colorspace: "Lab", compose: "Xor", expected: "0091d6400091cf800091d640" },
        { colorspace: "Lab", compose: "Over", expected: "0091d640008dcca00091d640" },
        { colorspace: "sRGB", compose: "Copy", expected: "204020404080c08020402040" },
    ].flatMap(test => [{ ...test, width: 1, height: 1 }, { ...test, width: 1025, height: 2 }]))(`sync: $colorspace border with $compose at $width x $height`, async ({ colorspace, compose, expected, width, height }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["-size", `${width}x${height}`, "xc:#4080c080", "-alpha", "On", "-colorspace", colorspace, "-bordercolor", "#20402040",
            "-compose", compose, "-border", "1x0", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe((expected.slice(0, 8) + expected.slice(8, 16).repeat(width) + expected.slice(16)).repeat(height));
    });
