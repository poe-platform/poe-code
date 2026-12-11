import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, 8-bit MSB RGB output.

    it.each([
        ["10X30", "0360bd06c7ffffff4b"],
        ["10x30", "0360bd06c7ffffff4b"],
        ["10", "296aab2bb2ffddea5b"],
    ])(`sync: preserves both brightness-contrast fields in %s`, async (geometry, expected) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const destination = new TextEncoder().encode("KEEP");
        const files = new Map([["a.ppm", input], ["out", destination]]);

        const argv = ["a.ppm", "-brightness-contrast", geometry, "-endian", "MSB", "-depth", "8", "rgb:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
