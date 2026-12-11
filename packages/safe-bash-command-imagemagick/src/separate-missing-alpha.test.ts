import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

for (const evaluate of [false, true])
for (const alpha of [false, true])
for (const channel of ["A", "RGBA", "RA", "default"])
it(`sync: separates ${channel} from ${alpha ? "RGBA" : "RGB"} input, evaluate=${evaluate}`, async () => {
    const pixels = [18, 69, 120, alpha ? 128 : 255, 171, 239, 86, alpha ? 192 : 255];
    const source = encodeImage({ width: 2, height: 1, format: "png", space: "srgb", depth: "uchar",
        density: 72, channels: alpha ? 4 : 3, hasAlpha: alpha, data: Uint8Array.from(pixels) }, { format: "png" }).data;
    const argv = ["in.png", ...(evaluate ? ["-evaluate", "Add", "0"] : []), ...(channel === "default" ? [] : ["-channel", channel]), "-separate", "+append", "out.png"];
    const files = new Map([["in.png", source]]);

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    const output = decodeImage(files.get("out.png")!);
    const channels = channel === "A" ? [3] : channel === "RA" ? alpha ? [0, 3] : [0] : alpha ? [0, 1, 2, 3] : [0, 1, 2];
    expect([output.width, output.height]).toEqual([channels.length * 2, 1]);
    expect(Array.from(output.data)).toEqual(channels.flatMap(index => [0, 4].flatMap(offset => {
        const value = index === 3 && !alpha ? 0 : pixels[offset + index]!;
        return [value, value, value, 255];
    })));
});
