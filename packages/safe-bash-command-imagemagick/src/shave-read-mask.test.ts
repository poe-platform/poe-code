import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference outputs for these PPM/PGM bytes.
const input = Buffer.concat([Buffer.from("P6\n7 5\n255\n"), Buffer.from(Array.from({ length: 105 }, (_, i) => (25 * i + 9) % 256))]);
const mask = Buffer.concat([Buffer.from("P5\n7 5\n255\n"), Buffer.from(Array.from({ length: 35 }, (_, i) => [9, 17, 22].includes(i) ? 255 : 0))]);

    it.each([
        { operations: ["-read-mask", "/mask.pgm", "-shave", "1x1"], expected: "0.39085" },
        { operations: ["-shave", "1x1", "-read-mask", "/mask.pgm"], expected: "0.188235" },
        { operations: ["-read-mask", "/mask.pgm", "-shave", "1x1", "+read-mask"], expected: "0.484183" },
        { operations: ["-shave", "1x1"], expected: "0.484183" },
    ])(`keeps read-mask statistics aligned with shaved pixels: $operations (sync)`, async ({ operations, expected }) => {
        const files = new Map([["/in.ppm", input], ["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in.ppm", ...operations, "-format", "%[fx:mean.r]", "info:/out"];

        const result = runMagickCliSync(args, files);
        expect({ ...result, stdout: result.stdout, stderr: result.stderr })
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
