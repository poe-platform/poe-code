import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects axes that round below one pixel.
const cases = [
    { density: "17", output: "KEEP", exitCode: 1 },
    { density: "1", output: "KEEP", exitCode: 1 },
    { density: "x36", output: "KEEP", exitCode: 1 },
    { density: "0x72", output: "KEEP", exitCode: 1 },
    { density: "11x72", output: "KEEP", exitCode: 1 },
    { density: "72x17", output: "KEEP", exitCode: 1 },
    { density: "18", output: "1x1,18,18", exitCode: 0 },
    { density: "36x", output: "2x1,36,36", exitCode: 0 },
    { density: "12x72", output: "1x2,12,72", exitCode: 0 },
];

    it.each(cases)(`handles -resample $density without clamping zero-sized axes (sync)`, async ({ density, output, exitCode }) => {
        const input = Buffer.concat([
            Buffer.from("P6\n3 2\n255\n"),
            Buffer.from("ff000000ff000000ffffee00991177245384", "hex"),
        ]);
        const files = new Map([["/im.ppm", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/im.ppm", "-filter", "point", "-resample", density, "-format", "%wx%h,%x,%y", "info:/out"];

        const result = runMagickCliSync(args, files);

        expect(result.exitCode).toBe(exitCode);
        expect(result.stdout).toBe("");
        if (exitCode) expect(result.stderr).toContain(density === "0x72" ? "invalid argument" : "negative or zero image size");
        else expect(result.stderr).toBe("");
        const actual = files.get("/out")!;
        expect(new TextDecoder().decode(actual)).toBe(output);
    });
