import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["u.saturation", [128, 128, 128, 204]],
        ["saturation", [128, 128, 128, 204]],
        ["u.hue", [149, 149, 149, 204]],
        ["u.lightness", [102, 102, 102, 204]],
        ["u", [51, 102, 153, 204]],
    ] as const)(`sync: matches native 8-bit FX %s`, async (expression, expected) => {
        const input = encodeImage({ width: 1, height: 1, data: Uint8Array.from([51, 102, 153, 204]), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
        const sentinel = new TextEncoder().encode("keep");
        const files = new Map([["input.png", input], ["out.png", sentinel]]);

        const args = ["input.png", "-channel", "RGB", "-fx", expression, "+channel", "out.png"];

        const result = runConvertCliSync(args, files);
        const output = files.get("out.png")!;
        expect(result.exitCode).toBe(0);
        expect(Array.from(decodeImage(output).data)).toEqual(expected);
    });
