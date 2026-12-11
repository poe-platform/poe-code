import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");

    // ImageMagick 7.1.2-35 Q16-HDRI, two identical PPM inputs and 8-bit RGB output.
    it.each([
        ["-sigmoidal-contrast", "%[fx:n]", "0d4d920f9aeac7d43d"],
        ["+sigmoidal-contrast", "%[fx:n]", "1153901396e4bfcc45"],
        ["-sigmoidal-contrast", "2", "0d4d920f9aeac7d43d"],
        ["-sigmoidal-contrast", "1", "0e4f911098e8c4d140"],
        ["+sigmoidal-contrast", "2", "1153901396e4bfcc45"],
        ["+sigmoidal-contrast", "1", "1051911298e6c2cf42"]
    ])(`sync: matches native %s %s for the full frame stack`, async (operator, strength, expected) => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["/a.ppm", input], ["/out", sentinel]]);

        const argv = ["/a.ppm", "/a.ppm", operator, strength, "+append", "-depth", "8", "rgb:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected.repeat(2));
    });
