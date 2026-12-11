import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    // ImageMagick 7.1.2-35: area limits use the requested frame dimensions.
    it.each([
        ["2@", 1, 1], ["4@", 2, 2], ["1x2@", 1, 1],
        ["1x1", 1, 1], ["2x2", 2, 2], ["2x4@", 1, 2],
        ["4x1@", 4, 1], ["9@", 4, 4], ["0@", 0, 0],
        ["0.25@", 0, 0], ["2x@", 2, 0], ["x2@", 0, 2],
    ] as const)(`resolves -frame %s area dimensions (sync)`, async (geometry, horizontal, vertical) => {
        const data = Uint8Array.from({ length: 7 * 6 * 4 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4) + 1);
        const input = encodeImage({ width: 7, height: 6, data, format: "png", depth: "uchar", density: 72, channels: 4, space: "srgb", hasAlpha: false }, { format: "png" }).data;
        const files = new Map([["/input.png", input]]);

        const options = ["-mattecolor", "#4275ac", "-frame", geometry];
        const argv = ["/input.png", ...options, "/output.png"];

        const result = runConvertCliSync(argv, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = decodeImage(files.get("/output.png")!);
        const width = 7 + horizontal * 2, height = 6 + vertical * 2;
        expect([output.width, output.height]).toEqual([width, height]);
        const expected: number[] = [];
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const sourceX = x - horizontal, sourceY = y - vertical;
            const inside = sourceX >= 0 && sourceX < 7 && sourceY >= 0 && sourceY < 6;
            const gray = sourceY * 7 + sourceX + 1;
            expected.push(...(inside ? [gray, gray, gray, 255] : [66, 117, 172, 255]));
        }
        expect(Array.from(output.data)).toEqual(expected);
    });
