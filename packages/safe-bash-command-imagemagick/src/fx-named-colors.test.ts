import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["red", [255, 0, 0]], ["green", [0, 128, 0]], ["blue", [0, 0, 255]],
        ["gold", [255, 215, 0]], ["cyan", [0, 255, 255]],
        ["r", [51, 51, 51]], ["g", [102, 102, 102]], ["b", [153, 153, 153]],
        ["gold/2", [128, 108, 0]], ["red.r", null], ["gold.g", null],
    ] as const)(`sync: resolves FX color %s and preserves output on invalid suffixes`, async (expression, expected) => {
        const input = encodeImage({ width: 1, height: 1, data: Uint8Array.from([51, 102, 153, 204]), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
        const sentinel = new TextEncoder().encode("keep");
        const files = new Map([["input.png", input], ["out.png", sentinel]]);

        const args = ["input.png", "-channel", "RGB", "-fx", expression, "+channel", "out.png"];

        const result = runConvertCliSync(args, files);
        const output = files.get("out.png")!;
        if (expected) {
            expect(result.exitCode).toBe(0);
            expect(Array.from(decodeImage(output).data)).toEqual([...expected, 204]);
        } else {
            expect(result.exitCode).toBe(1);
            expect(output).toEqual(sentinel);
        }
    });
