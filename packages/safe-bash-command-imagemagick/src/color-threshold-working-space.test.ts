import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Red, blue, gray50, black and white; ImageMagick 7.1.2-35 Q16-HDRI reference masks.
const input = encodeImage({ width: 5, height: 1,
    data: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255, 127, 127, 127, 255, 0, 0, 0, 255, 255, 255, 255, 255]),
    format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;

    it.each([
        ["HSL", [], "black-white", [2, 3, 4]],
        ["CMYK", [], "black-white", [0, 1, 4]],
        ["sRGB", [], "black-white", [0, 1, 2, 3, 4]],
        ["HSL", ["-channel", "R"], "black-white", [0, 2, 3, 4]],
        ["HSL", [], "red-blue", [0, 1]],
        ["CMYK", ["-channel", "RGB"], "black-white", [0, 1, 2, 3, 4]],
        ["CMYK", ["-channel", "K"], "black-white", [0, 1, 4]],
        ["CMYK", ["-channel", "Default"], "black-white", [0, 1, 4]],
    ] satisfies [string, string[], string, number[]][])(`sync: classifies %s working samples %j in %s`, async (space, settings, range, white) => {
        const files = new Map([["input.png", input]]);

        const operations = ["-colorspace", space, ...settings, "-color-threshold", range];
        const args = ["input.png", ...operations, "-colorspace", "sRGB", "-depth", "8", "rgb:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect([...output]).toEqual(Array.from({ length: 5 }, (_, index) => Array(3).fill(white.includes(index) ? 255 : 0)).flat());
    });
