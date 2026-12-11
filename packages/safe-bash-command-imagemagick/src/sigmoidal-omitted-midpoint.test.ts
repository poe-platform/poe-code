import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: a.ppm +sigmoidal-contrast GEOMETRY -depth 8 rgb:out.
const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");

    it.each([
        ["5x%", "ffffffffffffffffff"],
        ["5,%", "ffffffffffffffffff"],
        ["5/%", "ffffffffffffffffff"],
        ["5%", "ffffffffffffffffff"],
        ["5x0%", "06214107459364711a"]
    ])(`sync: matches native inverse sigmoidal contrast with %s`, async (geometry, expected) => {
        const files = new Map([["a.ppm", input], ["out", new TextEncoder().encode("KEEP")]]);

        const argv = ["a.ppm", "+sigmoidal-contrast", geometry, "-depth", "8", "rgb:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
