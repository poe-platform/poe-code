import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including the half-byte result for red 15 at contrast 10.

    it.each([
        ["0,10", "034b93059bf3cbd93a"],
        ["0x10", "034b93059bf3cbd93a"],
        ["0x9", "044b93069af1cad83b"],
        ["0x11", "014a93039bf4cbda39"],
    ])(`sync: rounds brightness-contrast %s like native`, async (geometry, expected) => {
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const destination = new TextEncoder().encode("KEEP");
        const files = new Map([["a.ppm", input], ["out", destination]]);

        const argv = ["a.ppm", "-brightness-contrast", geometry, "-endian", "MSB", "-depth", "8", "rgb:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
