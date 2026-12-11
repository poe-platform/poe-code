import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["u.red", null], ["u.green", null], ["u.blue", null],
        ["u.luma", null], ["u.luminance", null],
        ["u[0].red", null], ["p{0,0}.luma", null], ["u.p{0,0}.blue", null],
        ["u.r", [51, 51, 51]], ["u.g", [102, 102, 102]], ["u.b", [153, 153, 153]],
        ["luma", [95, 95, 95]], ["luminance", [95, 95, 95]], ["u.intensity", [95, 95, 95]],
    ] as const)(`sync: validates FX pixel qualifier %s before replacing output`, async (expression, expected) => {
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
