import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    for (const operation of ["+smush", "-smush"]) {
        it.each([
            { background: "none", pixel: [0, 0, 0, 0] },
            { background: "#12345680", pixel: [18, 52, 86, 128] },
            { background: "white", pixel: [255, 255, 255, 255] },
        ])(`sync: ${operation} preserves $background gaps between opaque images`, async ({ background, pixel }) => {
            const argv = ["-size", "2x2", "xc:red", "-size", "1x1", "xc:blue", "-background", background, operation, "1", "PNG32:out.png"];

            const files = new Map<string, Uint8Array>();
            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("out.png")!;
            const actual = decodeImage(output), red = [255, 0, 0, 255], blue = [0, 0, 255, 255];
            expect([actual.width, actual.height]).toEqual(operation === "+smush" ? [4, 2] : [2, 4]);
            // Native ImageMagick RGBA8 raster, including padding beside the smaller image.
            const pixels = operation === "+smush"
                ? [red, red, pixel, blue, red, red, pixel, pixel]
                : [red, red, red, red, pixel, pixel, blue, pixel];
            expect(Array.from(actual.data)).toEqual(pixels.flat());
        });
    }
