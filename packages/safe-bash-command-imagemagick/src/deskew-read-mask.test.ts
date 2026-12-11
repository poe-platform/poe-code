import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const pixels = new Uint8Array(32 * 12 * 3);
for (let y = 0; y < 12; y++) for (let x = 0; x < 32; x++) {
    const stripe = x > 2 && x < 29 && Math.abs(y - 3 - Math.floor(x / 8)) <= 1;
    pixels.set(stripe ? [22, 58, 90] : [235, 221, 243], (y * 32 + x) * 3);
}
const input = Buffer.concat([Buffer.from("P6\n32 12\n255\n"), pixels]);
const mask = Buffer.concat([Buffer.from("P5\n32 12\n255\n"), Uint8Array.from({ length: 384 }, (_, i) => i % 32 > 15 ? 255 : 0)]);
// Reference output: ImageMagick 7.1.2-35 Q16-HDRI for these exact PPM/PGM bytes.
const cases = [
    { name: "mask before deskew", operations: ["-read-mask", "mask.pgm", "-deskew", "0"], format: "%[fx:mean.r>0.1]", expected: "0" },
    { name: "mask after deskew", operations: ["-deskew", "0", "-read-mask", "mask.pgm"], format: "%[fx:mean.r>0.1]", expected: "1" },
    { name: "mask removed after deskew", operations: ["-read-mask", "mask.pgm", "-deskew", "0", "+read-mask"], format: "%[fx:mean.r>0.1]", expected: "1" },
    { name: "deskew without mask", operations: ["-deskew", "0"], format: "%[fx:mean.r>0.1]", expected: "1" },
    { name: "masked mean", operations: ["-read-mask", "mask.pgm", "-deskew", "0"], format: "%[fx:mean.r]", expected: "0" },
    { name: "mean after removing mask", operations: ["-read-mask", "mask.pgm", "-deskew", "0", "+read-mask"], format: "%[fx:mean.r]", expected: "0.799852" }
];

    it.each(cases)(`matches native deskew read-mask statistics: $name (sync)`, async ({ operations, format, expected }) => {
        const files = new Map([["in.ppm", input], ["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const args = ["in.ppm", ...operations, "-format", format, "info:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const output = files.get("out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
