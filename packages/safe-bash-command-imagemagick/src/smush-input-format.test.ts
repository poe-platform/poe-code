import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const inputs = [["a", 4, 3], ["b", 3, 5]] as const;
const fixtures = inputs.map(([name, width, height]) => {
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            data.set([20 + 45 * x, 15 + 40 * y, name === "a" ? 100 : 180,
                (x + y) % 4 === 0 ? 0 : x === 1 ? 100 : 255], (y * width + x) * 4);
        }
    }
    return [`/${name}.png`, encodeImage({ width, height, data, format: "png", space: "srgb",
        channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data] as const;
});

// ImageMagick 7.1.2-35: input escapes describe the first image, %w/%h the output.

    it.each([
        { args: ["/a.png", "/b.png", "+smush", "0"], expected: "a.png|a|png|4x3|7x5" },
        { args: ["/a.png", "/b.png", "-smush", "1"], expected: "a.png|a|png|4x3|4x9" },
        { args: ["/b.png", "/a.png", "+smush", "0"], expected: "b.png|b|png|3x5|7x5" },
        { args: ["/b.png", "/a.png", "-smush", "1"], expected: "b.png|b|png|3x5|4x9" },
        { args: ["/a.png", "+smush", "0"], expected: "a.png|a|png|4x3|4x3" },
        { args: ["/a.png", "-smush", "1"], expected: "a.png|a|png|4x3|4x3" },
        { args: ["/a.png"], expected: "a.png|a|png|4x3|4x3" },
        { args: ["/a.png", "/b.png", "+append"], expected: "a.png|a|png|4x3|7x5" },
    ])(`sync: retains first input format escapes for $args`, async ({ args, expected }) => {
        const files = new Map(fixtures);

        const argv = ["-quiet", ...args, "-format", "%f|%t|%e|%G|%wx%h", "info:"];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(expected);
    });
