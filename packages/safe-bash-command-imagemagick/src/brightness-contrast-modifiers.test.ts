import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI output for the same PPM and 8-bit RGB arguments.

    it.each([
        ["(10x30)", "0360bd06c7ffffff4b"],
        ["1#0x30", "0360bd06c7ffffff4b"],
        ["10x30", "0360bd06c7ffffff4b"],
        ["10#30x5", "ffffffffffffffffff"],
        ["1030x5", "ffffffffffffffffff"],
    ] as const)(`sync: matches native brightness-contrast modifiers for %s`, async (geometry, expected) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["a.ppm", input], ["out", sentinel]]);

        const argv = ["a.ppm", "-brightness-contrast", geometry, "-endian", "MSB", "-depth", "8", "rgb:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Array.from(output, value => value.toString(16).padStart(2, "0")).join("")).toBe(expected);
    });
