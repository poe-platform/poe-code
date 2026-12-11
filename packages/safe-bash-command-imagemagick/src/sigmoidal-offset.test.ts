import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["-sigmoidal-contrast", "5x+40%", "000000000000000000"],
        ["+sigmoidal-contrast", "5x+40%", "ffffffffffffffffff"],
        ["-sigmoidal-contrast", "5%", "000000000000000000"],
        ["+sigmoidal-contrast", "5%", "ffffffffffffffffff"],
        ["-sigmoidal-contrast", "5,+40%", "0b54b10cbaf7e3eb3f"],
        ["-sigmoidal-contrast", "5x-40%", "3bc6f042f2fefbfcb2"]
    ])(`sync: matches native %s %s`, async (option, geometry, expected) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI: x+ starts an offset, comma+ a midpoint.
        const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["/a.ppm", input], ["/out", sentinel]]);

        const argv = ["/a.ppm", option, geometry, "-depth", "8", "rgb:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
