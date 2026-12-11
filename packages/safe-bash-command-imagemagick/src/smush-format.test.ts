import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 keeps the first input's format before selecting an encoder.

    it.each([
        { name: "horizontal PPM first", inputs: ["in.ppm", "xc:red"], operation: ["+smush", "0"], expected: "PPM" },
        { name: "horizontal XC first", inputs: ["xc:red", "in.ppm"], operation: ["+smush", "0"], expected: "XC" },
        { name: "vertical PPM first", inputs: ["in.ppm", "xc:red"], operation: ["-smush", "1"], expected: "PPM" },
        { name: "vertical XC first", inputs: ["xc:red", "in.ppm"], operation: ["-smush", "1"], expected: "XC" },
        { name: "single PPM", inputs: ["in.ppm"], operation: ["-smush", "1"], expected: "PPM" },
        { name: "horizontal JPEG first", inputs: ["in.jpg", "xc:red"], operation: ["+smush", "0"], expected: "JPEG" },
        { name: "vertical JPEG first", inputs: ["in.jpg", "xc:red"], operation: ["-smush", "1"], expected: "JPEG" },
        { name: "unmodified PPM control", inputs: ["in.ppm"], operation: [], expected: "PPM" },
        { name: "append control", inputs: ["in.ppm", "xc:red"], operation: ["+append"], expected: "PPM" },
    ])(`sync: $name`, async ({ inputs, operation, expected }) => {
        const ppm = new Uint8Array([...new TextEncoder().encode("P6\n2 1\n255\n"), 10, 20, 30, 90, 110, 130]);
        const files = new Map([
            ["in.ppm", ppm],
            ["in.jpg", encodeImage(decodeImage(ppm), { format: "jpeg" }).data],
        ]);

        const argv = [...inputs, ...operation, "-format", "%m|%[magick]", "info:"];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(`${expected}|${expected}`);
    });
