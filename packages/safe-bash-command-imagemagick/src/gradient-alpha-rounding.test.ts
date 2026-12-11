import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA samples, independent of RGB rounding.

    it.each([
        { colors: "none-white", depth: 8, alpha: [0, 43, 85, 128, 170, 213, 255] },
        { colors: "white-none", depth: 8, alpha: [255, 213, 170, 128, 85, 43, 0] },
        { colors: "none-white", depth: 16, alpha: [0, 10923, 21845, 32768, 43690, 54613, 65535] },
        { colors: "white-none", depth: 16, alpha: [65535, 54613, 43690, 32768, 21845, 10923, 0] }
    ])(`sync: rounds gradient:$colors alpha at depth $depth`, async ({ colors, depth, alpha }) => {
        const args = ["-size", "1x7", `gradient:${colors}`, "-endian", "MSB", "-depth", String(depth), "rgba:-"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
        expect(output.length).toBe(7 * 4 * depth / 8);
        const samples = depth === 8 ? [...output] : Array.from({ length: 28 }, (_, index) => output.readUInt16BE(index * 2));
        expect(samples.filter((_, index) => index % 4 === 3)).toEqual(alpha);
        expect(samples.filter((_, index) => index % 4 !== 3)).toEqual(alpha.flatMap(value => Array(3).fill(value === 0 ? 0 : 2 ** depth - 1)));
    });
