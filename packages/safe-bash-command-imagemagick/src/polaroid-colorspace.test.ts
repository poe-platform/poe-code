import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, seed 7, 8x6 red canvas.

    it.each([
        { colorspace: "Gray", polaroid: false, expected: "Gray|gray  1.0|0.454545" },
        { colorspace: "LinearGray", polaroid: false, expected: "LinearGray|lineargray  1.0|1" },
        { colorspace: "sRGB", polaroid: false, expected: "sRGB|srgb  3.0|0.454545" },
        { colorspace: "Gray", polaroid: true, expected: "sRGB|srgba 4.0|0.454545" },
        { colorspace: "LinearGray", polaroid: true, expected: "sRGB|srgba 4.0|0.454545" },
        { colorspace: "sRGB", polaroid: true, expected: "sRGB|srgba 4.0|0.454545" },
        { colorspace: "CMYK", polaroid: true, expected: "CMYK|cmyka 5.0|0.454545" },
        { colorspace: "RGB", polaroid: true, expected: "RGB|rgba 4.0|1" },
        ...["Gray", "LinearGray"].map(colorspace => ({
            colorspace, polaroid: true, pixels: true,
            expected: "6abb6b2c2cb358507c1e7025f18f86892005947ef6bea321b024131bb74fd946",
        })),
    ])(`sync: $colorspace polaroid=$polaroid pixels=$pixels matches native`, async ({ colorspace, polaroid, expected, ...test }) => {
        const pixels = "pixels" in test && test.pixels;
        const argv = ["-seed", "7", "-size", "8x6", "xc:red", "-colorspace", colorspace,
            ...(polaroid ? ["-polaroid", "0"] : []),
            ...(pixels ? ["-depth", "8", "rgba:out"] : ["-format", "%[colorspace]|%[channels]|%[gamma]", "info:out"])];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("out")!;
        if (pixels) expect(output.byteLength).toBe(4896);
        expect(pixels ? createHash("sha256").update(output).digest("hex") : new TextDecoder().decode(output)).toBe(expected);
    });
