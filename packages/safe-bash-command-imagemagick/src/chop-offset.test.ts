import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Dimensions and pixels verified against native ImageMagick on a 5x3 gray grid.

    it.each([
        ["+2+1", 2, 1, [10, 20]],
        ["+1+1", 1, 1, [10]],
        ["+2+1%", 2, 1, [10, 20]],
        ["3x2+2+1", 2, 1, [10, 20]],
        ["0x0+2+1", 5, 3, Array.from({ length: 15 }, (_, i) => (i + 1) * 10)],
        ["x2+2+1", 5, 1, [10, 20, 30, 40, 50]],
    ] as const)(`chops %s with native dimensions and pixels (sync)`, async (geometry, width, height, values) => {
        const pixels = Uint8Array.from({ length: 60 }, (_, i) => i % 4 === 3 ? 255 : (Math.floor(i / 4) + 1) * 10);
        const input = await sharp(pixels, { raw: { width: 5, height: 3, channels: 4 } }).png().toBuffer();
        const files = new Map([["/input.png", input]]);

        const args = ["/input.png", "-chop", geometry, "/output.png"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = decodeImage(files.get("/output.png")!);
        expect([output.width, output.height]).toEqual([width, height]);
        expect(output.data).toEqual(Uint8Array.from(values.flatMap(value => [value, value, value, 255])));
    });
