import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI outputs, including the trailing space without alpha.

    it.each([
        { input: ["in.pgm"], type: [], expected: "Gray|DirectClass Gray " },
        { input: ["in.pgm"], type: ["-type", "TrueColor"], expected: "Gray|DirectClass Gray " },
        { input: ["in.pgm"], type: ["-type", "TrueColorAlpha"], expected: "Gray|DirectClass Gray Alpha" },
        { input: ["xc:red", "-colorspace", "Gray"], type: ["-type", "TrueColor"], expected: "Gray|DirectClass Gray " },
        { input: ["xc:red", "-colorspace", "Gray"], type: ["-type", "TrueColorAlpha"], expected: "Gray|DirectClass Gray Alpha" },
        { input: ["xc:#806020"], type: ["-type", "TrueColor"], expected: "sRGB|DirectClass sRGB " },
        { input: ["xc:#806020"], type: ["-type", "TrueColorAlpha"], expected: "sRGB|DirectClass sRGB Alpha" },
    ])(`retains colorspace for $input $type via sync`, async ({ input, type, expected }) => {
        const pgm = Buffer.concat([Buffer.from("P5\n6 5\n255\n"), Buffer.from(Array.from({ length: 30 }, (_, i) => i * 8))]);
        const files = new Map([["in.pgm", pgm], ["out", Buffer.from("KEEP")]]);

        const args = [...input, ...type, "-format", "%[colorspace]|%r", "info:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        expect(Buffer.from(files.get("out")!).toString()).toBe(expected);
    });
