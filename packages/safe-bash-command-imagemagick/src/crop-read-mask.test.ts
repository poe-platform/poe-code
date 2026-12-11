import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI outputs for these exact PPM/PGM bytes.
const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => i * 7))]);
const mask = Buffer.concat([Buffer.from("P5\n4 3\n255\n"), Buffer.from("00ff00000000000000000000", "hex")]);
const cases = [
    { operations: ["-read-mask", "mask.pgm", "-crop", "2x2+1+0"], expected: "2x2 0.0823529" },
    { operations: ["-read-mask", "mask.pgm"], expected: "4x3 0.0823529" },
    { operations: ["-crop", "2x2+1+0"], expected: "2x2 0.288235" },
    { operations: ["-read-mask", "mask.pgm", "-crop", "2x2+1+0", "+read-mask"], expected: "151c232a31386970777e858c", raw: true },
];

    it.each(cases)(`matches native read-mask crop: $operations, sync`, async ({ operations, expected, raw }) => {
        const files = new Map([["in.ppm", input], ["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const args = ["in.ppm", ...operations, ...(raw ? ["-depth", "8", "rgb:out"] : ["-format", "%wx%h %[fx:mean.r]", "info:out"])];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(raw ? Buffer.from(bytes).toString("hex") : new TextDecoder().decode(bytes)).toBe(expected);
    });
