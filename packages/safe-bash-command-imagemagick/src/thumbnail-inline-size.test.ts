import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const ppm = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([10, 20, 30, 90, 110, 130])]);
// Native ImageMagick 7.1.2-35 writes zero for generated sources, replacing stale metadata.

    it.each([
        { input: "xc:red", size: "0" },
        { input: "canvas:red", size: "0" },
        { input: "pattern:checkerboard", size: "0" },
        { input: "in.ppm", size: "17" },
    ])(`writes thumbnail source size for $input (sync)`, async ({ input, size }) => {
        for (const metadata of [[], ["-set", "Thumb::Size", "99"]]) {

            const files = new Map([["in.ppm", ppm]]);
            const args = ["-size", "8x6", input, ...metadata, "-thumbnail", "4x3", "-format", "%[Thumb::Size]", "info:"];
            let stdout = "", stderr = "", exitCode: number;
            {
                const result = runMagickCliSync(args, files);
                ({ stdout, stderr, exitCode } = result);
            }
            expect({ stdout, stderr, exitCode }).toEqual({ stdout: size, stderr: "", exitCode: 0 });
        }
    });
