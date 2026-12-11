import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  for (const hasAlpha of [false, true]) {
    it.each([
        { value: "100,100,100", expected: [0x4321, 0x8765, 0xabcd] },
        { value: "80,60,120", expected: [0x4673, 0x4913, 0x78b1] },
    ])(`preserves native Q16 modulation $value via sync, alpha=${hasAlpha}`, async ({ value, expected }) => {
        // ImageMagick 7.1.2 Q16-HDRI reference RGB16 samples.
        const samples = [0x4321, 0x8765, 0xabcd, hasAlpha ? 0x9876 : 65535];
        const input = encodeImage({ width: 1, height: 1, format: "png", space: "srgb", channels: hasAlpha ? 4 : 3,
            density: 72, hasAlpha, depth: "ushort", data16: Uint16Array.from(samples),
            data: Uint8Array.from(samples, value => Math.round(value / 257)) }, { format: "png" }).data;
        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", "-modulate", value, "/out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect(output.depth).toBe("ushort");
        expect(Array.from(output.data16 ?? [])).toEqual([...expected, samples[3]]);
    });
}
