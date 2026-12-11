import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI: grayscale metadata and subsequent sRGB RGBA8 output.
const cases = [
    { method: "Average", gray: 46 },
    { method: "Mean", gray: 46 },
    { method: "Rec601Luma", gray: 89 },
    { method: "Rec709Luma", gray: 89 },
    { method: "RMS", gray: 61 },
    { method: "Brightness", gray: 103 },
    { method: "MS", gray: 255 },
    { method: "Lightness", gray: 56 },
    { method: "Rec601Luminance", gray: 97, linear: true },
    { method: "Rec709Luminance", gray: 94, linear: true },
    { method: "Average", gray: 105, srgb: true }
];

    it.each(cases)(`sync: labels $method grayscale and converts its samples to sRGB ($gray)`, async ({ method, gray, linear, srgb }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#345caa80", ...(srgb ? [] : ["-colorspace", "RGB"]), "-grayscale", method,
            "-format", "%[colorspace]:%[channels]:%[gamma]", "-write", "info:",
            "-colorspace", "sRGB", "-depth", "8", "rgba:out.rgba"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(result.stdout).toBe(linear ? "LinearGray:lineargraya 2.0:1" : "Gray:graya 2.0:0.454545");
        const output = files.get("out.rgba")!;
        expect([...output]).toEqual([gray, gray, gray, 128]);
    });
