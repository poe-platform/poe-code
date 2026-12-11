import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P6\n3 2\n255\n"),
    Buffer.from("ff000000ff000000ffffee00991177245384", "hex"),
]);

// ImageMagick 7.1.2-35 Q16-HDRI: separators preserve both resolution axes.

    it.each([
        ["144/72", "6x2,144,72"],
        ["72,144", "3x4,72,144"],
        ["144,72", "6x2,144,72"],
        ["72/144", "3x4,72,144"],
        ["144x72", "6x2,144,72"],
        ["72x144", "3x4,72,144"],
    ])(`resamples both axes for %s (sync)`, async (resolution, expected) => {

        const files = new Map([["/im.ppm", input], ["/out", Buffer.from("KEEP")]]);
        const args = ["/im.ppm", "-filter", "point", "-resample", resolution, "-format", "%wx%h,%x,%y", "info:/out"];

        const result = runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
