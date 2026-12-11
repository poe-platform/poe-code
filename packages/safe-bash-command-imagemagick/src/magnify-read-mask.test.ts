import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI statistics for the same 3x3 pixel art and mask.
const cases = [
    { name: "masked magnification", operations: ["-read-mask", "mask.pgm", "-magnify"], expected: "0" },
    { name: "masked input", operations: ["-read-mask", "mask.pgm"], expected: "0.535294" },
    { name: "mask removed after magnification", operations: ["-read-mask", "mask.pgm", "-magnify", "+read-mask"], expected: "0.621024" },
    { name: "unmasked magnification", operations: ["-magnify"], expected: "0.621024" },
];

    it.each(cases)(`matches native magnify read-mask statistics: $name, sync`, async ({ operations, expected }) => {
        const colors = ["ef4020", "2266ee", "17df90"];
        const files = new Map([
            ["im.ppm", Buffer.concat([Buffer.from("P6\n3 3\n255\n"), Buffer.from([0, 1, 1, 0, 0, 1, 2, 0, 0].map(index => colors[index]).join(""), "hex")])],
            ["mask.pgm", Buffer.concat([Buffer.from("P5\n3 3\n255\n"), Buffer.from([0, 255, 0, 255, 0, 255, 0, 255, 0])])],
            ["out", Buffer.from("KEEP")],
        ]);

        const argv = ["im.ppm", ...operations, "-format", "%[fx:mean.r]", "info:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString()).toBe(expected);
    });
