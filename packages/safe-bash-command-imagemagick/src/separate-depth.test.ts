import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

for (const evaluate of [false, true])
for (const alpha of [false, true])
for (const [channel, index] of [["R", 0], ["G", 1], ["B", 2], ...(alpha ? [["A", 3] as const] : [])] as const)

    it(`sync: separates exact 16-bit ${channel} samples, alpha=${alpha}, evaluate=${evaluate}`, async () => {
        const data16 = new Uint16Array([0x1234, 0x4567, 0x789a, alpha ? 0x8001 : 65535,
            0xabcd, 0xef01, 0x5678, alpha ? 0xc003 : 65535]);
        const source = encodeImage({ width: 2, height: 1, format: "png", space: "srgb", depth: "ushort",
            density: 72, channels: alpha ? 4 : 3, hasAlpha: alpha, data16,
            data: Uint8Array.from(data16, value => Math.round(value / 257)) }, { format: "png" }).data;
        const arithmetic = evaluate ? ["-evaluate", "Add", "0.4"] : [];
        const argv = ["in.png", ...arithmetic, "-channel", channel, "-separate", "+channel", ...arithmetic, "out.png"];
        const files = new Map([["in.png", source]]);

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height, output.hasAlpha]).toEqual([2, 1, false]);
        expect(Array.from(output.data16!)).toEqual([0, 4].flatMap(offset => {
            const value = data16[offset + index]! + (evaluate ? 1 : 0);
            return [value, value, value, 65535];
        }));
    });
