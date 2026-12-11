import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI outputs for these exact PPM/PGM bytes.
const input = Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.from(Array.from({ length: 24 }, (_, i) => i * 10))]);
const mask = Buffer.concat([Buffer.from("P5\n4 2\n255\n"), Buffer.from([0, 255, 255, 0, 255, 0, 0, 255])]);
const cases = [
    { name: "negative roll minimum", operations: ["-read-mask", "mask.pgm", "-roll", "-1+0", "-format", "%[fx:minima.r]"], output: "info:out", expected: "0.117647" },
    { name: "negative roll maximum", operations: ["-read-mask", "mask.pgm", "-roll", "-1+0", "-format", "%[fx:maxima.r]"], output: "info:out", expected: "0.823529" },
    { name: "positive roll minimum", operations: ["-read-mask", "mask.pgm", "-roll", "+1+0", "-format", "%[fx:minima.r]"], output: "info:out", expected: "0.117647" },
    { name: "mask applied after roll", operations: ["-roll", "-1+0", "-read-mask", "mask.pgm", "-format", "%[fx:minima.r]"], output: "info:out", expected: "0.235294" },
    { name: "whole-width roll", operations: ["-read-mask", "mask.pgm", "-roll", "+8+0", "-format", "%[fx:minima.r]"], output: "info:out", expected: "0.117647" },
    { name: "unmasked wrapped pixels", operations: ["-roll", "-5+3"], output: "PNG32:out", expected: "96a0aaffb4bec8ffd2dce6ff78828cff1e2832ff3c4650ff5a646eff000a14ff" },
];

    it.each(cases)(`matches native read-mask roll: $name, sync`, async ({ operations, output, expected }) => {
        const files = new Map([["in.ppm", input], ["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const args = ["in.ppm", ...operations, output];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        if (output === "info:out") expect(new TextDecoder().decode(bytes)).toBe(expected);
        else {
            const image = decodeImage(bytes);
            expect([image.width, image.height]).toEqual([4, 2]);
            expect(Buffer.from(image.data).toString("hex")).toBe(expected);
        }
    });
