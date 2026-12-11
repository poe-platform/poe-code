import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const fixtures = [["/in.ppm", new Uint8Array([
    ...new TextEncoder().encode("P6\n2 1\n255\n"), 10, 20, 30, 90, 110, 130,
])]] as const;

// ImageMagick 7.1.2-35 reports the first input's byte size, not the new canvas size.

    it.each([
        { args: ["/in.ppm", "xc:red", "+smush", "0"], expected: "17|17B" },
        { args: ["/in.ppm", "xc:red", "-smush", "1"], expected: "17|17B" },
        { args: ["/in.ppm", "+smush", "0"], expected: "17|17B" },
        { args: ["/in.ppm", "-smush", "1"], expected: "17|17B" },
        { args: ["xc:red", "/in.ppm", "+smush", "0"], expected: "0|0B" },
        { args: ["xc:red", "/in.ppm", "-smush", "1"], expected: "0|0B" },
        { args: ["/in.ppm"], expected: "17|17B" },
        { args: ["/in.ppm", "xc:red", "+append"], expected: "17|17B" },
    ])(`sync: retains first input byte size for $args`, async ({ args, expected }) => {
        const files = new Map(fixtures);

        const argv = ["-quiet", ...args, "-format", "%B|%b", "info:"];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(expected);
    });
