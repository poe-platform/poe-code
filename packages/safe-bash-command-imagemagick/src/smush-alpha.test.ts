import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each(["+smush", "-smush"])(`sync: %s preserves low RGBA16 alpha and raster extent`, async operation => {
        const samples = [0x1122, 0x3344, 0x5566, 1, 0x1122, 0x3344, 0x5566, 1];
        const input = encodeImage({ width: 2, height: 1,
            data: Uint8Array.from(samples, value => Math.round(value / 257)),
            data16: Uint16Array.from(samples), format: "png", space: "srgb",
            channels: 4, depth: "ushort", density: 72, hasAlpha: true
        }, { format: "png" }).data;
        const files = new Map([["in.png", input]]);

        const argv = ["-background", "none", "in.png", "in.png", operation, "0", "out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.png")!;
        const actual = decodeImage(output);
        expect([actual.width, actual.height]).toEqual(operation === "+smush" ? [4, 1] : [2, 2]);
        expect(Array.from(actual.data16 ?? [])).toEqual([...samples, ...samples]);
    });
