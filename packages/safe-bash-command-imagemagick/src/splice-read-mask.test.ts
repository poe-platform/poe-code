import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI outputs for these exact PPM/PGM bytes.
const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => i * 7))]);
const mask = Buffer.concat([Buffer.from("P5\n4 3\n255\n"), Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 0, 0, 255, 255])]);
const cases = [
    { geometry: "1x1+1+1", expected: "5x4 0.527059" },
    { geometry: "1x0+2+0", expected: "5x3 0.527059" },
    { geometry: "0x1+0+1", expected: "4x4 0.527059" },
    { geometry: "0x0", expected: "4x3 0.527059" },
    { geometry: "1x1+1+1", removeMask: true, expected: "5x4 0.671765" },
];

    it.each(cases)(`matches native read-mask splice: $geometry $removeMask, sync`, async ({ geometry, removeMask, expected }) => {
        const files = new Map([["in.ppm", input], ["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const args = ["in.ppm", "-read-mask", "mask.pgm", ...(removeMask ? [] : ["-background", "#123456"]), "-splice", geometry, ...(removeMask ? ["+read-mask"] : []), "-format", "%wx%h %[fx:mean.r]", "info:out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(new TextDecoder().decode(bytes)).toBe(expected);
    });
