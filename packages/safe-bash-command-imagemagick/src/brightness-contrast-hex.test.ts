import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: raw 8-bit RGB output for this PPM fixture.

    it.each([
        ["10,0x10", "1865b31abbffeefe53"],
        ["10x0x10", "1865b31abbffeefe53"],
        ["10x16", "1865b31abbffeefe53"],
        ["10x0x20", "005fbf03c9ffffff49"],
        ["10x32", "005fbf03c9ffffff49"],
    ] as const)(`sync: reads contrast from %s`, async (geometry, expected) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["a.ppm", input], ["out", sentinel]]);

        const argv = ["a.ppm", "-brightness-contrast", geometry, "-endian", "MSB", "-depth", "8", "rgb:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
