import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference values.
// The reference ramp retains 12 colors without conversion and 10 with default dithering.
const input = Buffer.concat([Buffer.from("P6\n12 1\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => [70, 90, 120][i % 3]! + (Math.floor(i / 3) * 7) % 19))]);

    it.each([
        { operations: [], count: "12", pixels: "465a784d617f546886485c7a4f6381566a884a5e7c516583586c8a4c607e536785475b79" },
        { operations: ["-type", "Palette"], count: "10", pixels: "465a784d617f546886485c7a4f6381566a884a5e7c516583586c8a4d617f536785465a78" },
        { operations: ["+dither", "-type", "Palette"], count: "12", pixels: "465a784d617f546886485c7a4f6381566a884a5e7c516583586c8a4c607e536785475b79" },
    ])(`sync: low-contrast ramp $operations`, async ({ operations, count, pixels }) => {

        const files = new Map<string, Uint8Array>([["in.ppm", input]]);
        const argv = ["in.ppm", ...operations, "-format", "%k", "-write", "info:count", "-depth", "8", "rgb:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        for (const [path, encoding, expected] of [["count", "utf8", count], ["out", "hex", pixels]] as const) {
            const bytes = files.get(path)!;
            expect(Buffer.from(bytes).toString(encoding)).toBe(expected);
        }
    });
