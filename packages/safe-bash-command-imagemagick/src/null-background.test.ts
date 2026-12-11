import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI fills null input with the active background.

it.each([
    { name: "default white", input: ["null:"], pixel: "ffffffff", pixels: 1 },
    { name: "red background", input: ["-background", "red", "null:"], pixel: "ff0000ff", pixels: 1 },
    { name: "transparent background", input: ["-background", "none", "null:"], pixel: "00000000", pixels: 1 },
    { name: "reset background", input: ["-background", "red", "+background", "null:"], pixel: "ffffffff", pixels: 1 },
    { name: "fixed one-pixel size", input: ["-size", "8x4", "null:"], pixel: "ffffffff", pixels: 1 },
    { name: "background captured at input", input: ["-background", "red", "null:", "-background", "blue"], pixel: "ff0000ff", pixels: 1 },
    { name: "default remap palette", input: ["in.ppm", "+dither", "-remap", "null:"], pixel: "ffffffff", pixels: 32 },
    { name: "red remap palette", input: ["in.ppm", "-background", "red", "+dither", "-remap", "null:"], pixel: "ff0000ff", pixels: 32 },
])(`sync: null input uses $name`, async ({ input, pixel, pixels }) => {
    for (const report of [false, true]) {
        const ppm = Buffer.concat([Buffer.from("P6\n8 4\n255\n"), Buffer.from(Array.from({ length: 96 }, (_, i) => (13 * i + 9) % 256))]);
        const files = new Map<string, Uint8Array>([["in.ppm", ppm]]);

        const args = [...input, ...(report ? ["-format", "%[colorspace]|%k", "info:out"] : ["-depth", "8", "rgba:out"])];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString(report ? "utf8" : "hex")).toBe(report ? "sRGB|1" : pixel.repeat(pixels));
    }
});
