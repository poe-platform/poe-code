import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

{

    async function convert(samples: number[], operations: string[]) {
        const input = encodeImage({ width: samples.length / 4, height: 1,
            data: Uint8Array.from(samples, value => Math.round(value / 257)),
            data16: Uint16Array.from(samples),
            format: "png", space: "srgb", channels: 4, depth: "ushort", density: 72, hasAlpha: true
        }, { format: "png" }).data;
        const argv = ["in.png", ...operations, "PNG64:out.png"];
        const files = new Map<string, Uint8Array>([["in.png", input]]);

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        return files.get("out.png")!;
    }

    it.each([undefined, "Default", "default", "All", "RGBA", "RGB"])(`sync: constant Polynomial respects channel %s`, async channel => {
        const samples = [11, 22, 33, 88, 55, 66, 77, 99].map(value => value * 257);
        const output = await convert(samples, [
            ...(channel ? ["-channel", channel] : []), "-function", "Polynomial", "0.8", "-depth", "16"
        ]);
        expect([...decodeImage(output).data16!]).toEqual(samples.map((value, index) =>
            channel === "RGB" && index % 4 === 3 ? value : 52428));
    });

    // Native ImageMagick Q16-HDRI results, compared as full-depth samples.
    it.each([
        [[], [0x4321, 0x8765, 0xabcd]],
        [["-function", "Polynomial", "1,0"], [0x4321, 0x8765, 0xabcd]],
        [["-function", "Polynomial", "0.5,0.2"], [0x54c4, 0x76e6, 0x891a]],
        [["-function", "Sinusoid", "1"], [0xff9e, 0x68e4, 0x0f68]],
    ] as const)(`sync: preserves full-depth function output %j`, async (operations, expected) => {
        const output = await convert([0x4321, 0x8765, 0xabcd, 65535], ["-channel", "RGB", ...operations]);
        expect(output[24]).toBe(16);
        expect([...decodeImage(output).data16!]).toEqual([...expected, 65535]);
    });

    it.each(["R", "A"])(`sync: preserves unselected channels for %s`, async channel => {
        const samples = [1, 17185, 52719, 39030];
        for (const parameters of ["1,0", "0.5,0.2"]) {
            const output = await convert(samples, ["-channel", channel, "-function", "Polynomial", parameters, "+channel", "-depth", "16"]);
            expect([...decodeImage(output).data16!]).toEqual(samples.map((value, index) =>
                parameters === "0.5,0.2" && index === (channel === "R" ? 0 : 3) ? Math.round(value * 0.5 + 65535 * 0.2) : value));
        }
    });

}
