import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick Q16-HDRI reference, decoded as 8-bit RGB.
const samples = [[36, 108, 201], [83, 17, 223], [194, 150, 49]];

for (const reverse of [false, true])
it.each(["Pow", "Mean"])(`evaluates sequence %s (sync, reverse=${reverse})`, async operation => {
    const files = new Map<string, Uint8Array>();

    const pixels = reverse ? [...samples].reverse() : samples;
    for (const [index, rgb] of pixels.entries()) {
        const input = encodeImage({ width: 1, height: 1, data: Uint8Array.of(...rgb, 255),
            format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;
        files.set(`/in${index}.png`, input);

    }
    const args = ["/in0.png", "/in1.png", "/in2.png", "-evaluate-sequence", operation, "/out.png"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = decodeImage(files.get("/out.png")!);
    expect(Array.from(output.data)).toEqual(operation === "Pow" ? [0, 0, 0, 255] : [104, 92, 158, 255]);
});
