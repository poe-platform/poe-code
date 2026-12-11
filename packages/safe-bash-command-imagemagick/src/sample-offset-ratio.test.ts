import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Complete raw RGB output from native ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { offset: "75:25", expected: [1, 5, 25, 29] },
        { offset: "50:1", expected: [2, 6, 26, 30] },
        { offset: "0", expected: [1, 4, 17, 20] },
        { offset: "75x25", expected: [3, 7, 27, 31] },
    ])(`sync samples with offset $offset`, async ({ offset, expected }) => {
        const input = Uint8Array.from({ length: 48 * 3 }, (_, index) => Math.floor(index / 3) + 1);
        const files = new Map([["/in.rgb", input]]);

        const args = ["-size", "8x6", "-depth", "8", "rgb:/in.rgb", "-define", `sample:offset=${offset}`, "-sample", "2x2!", "-depth", "8", "rgb:/out.rgb"];

        const result = runConvertCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.rgb")!;
        expect([...output]).toEqual(expected.flatMap(value => [value, value, value]));
    });
