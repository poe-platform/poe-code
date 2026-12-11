import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI outputs for these exact PPM/PGM bytes.
const input = Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.from(Array.from({ length: 24 }, (_, i) => i * 10))]);
const mask = Buffer.concat([Buffer.from("P5\n4 2\n255\n"), Buffer.from([0, 255, 255, 0, 255, 0, 0, 255])]);
const cases = [
    { name: "negate after masked copy", operations: ["-copy", "2x1", "+2+1", "-negate", "+write-mask"], expected: "fff5ebff1e2832ff3c4650ffa59b91ff78828cff695f55fffff5ebff2d2319ff" },
    { name: "mask removed before negate", operations: ["-copy", "2x1", "+2+1", "+write-mask", "-negate"], expected: "fff5ebffe1d7cdffc3b9afffa59b91ff877d73ff695f55fffff5ebff2d2319ff" },
    { name: "negate without copy", operations: ["-negate", "+write-mask"], expected: "fff5ebff1e2832ff3c4650ffa59b91ff78828cff695f55ff4b4137ffd2dce6ff" },
    { name: "immediate masked copy", operations: ["-copy", "2x1+0+0", "+2+1", "+write-mask"], expected: "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff000a14ffd2dce6ff" },
];

    it.each(cases)(`matches native copy write-mask: $name, sync`, async ({ operations, expected }) => {
        const files = new Map([["in.ppm", input], ["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const args = ["in.ppm", "-write-mask", "mask.pgm", ...operations, "PNG32:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        const image = decodeImage(bytes);
        expect([image.width, image.height]).toEqual([4, 2]);
        expect(Buffer.from(image.data).toString("hex")).toBe(expected);
    });
