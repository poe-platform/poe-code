import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        { operator: "-level", endpoints: "0%,100%", expected: [0x4321, 0x8765, 0xabcd] },
        { operator: "+level", endpoints: "0%,100%", expected: [0x4321, 0x8765, 0xabcd] },
        { operator: "-level", endpoints: "20%,80%", expected: [0x1a8d, 0x8c53, 0xc901] },
        { operator: "+level", endpoints: "20%,80%", expected: [0x5b7a, 0x8470, 0x9a48] },
    ])(`preserves native Q16 samples for $operator $endpoints via sync`, async ({ operator, endpoints, expected }) => {
        const samples = [0x4321, 0x8765, 0xabcd, 65535];
        const input = encodeImage({ width: 1, height: 1, format: "png", space: "srgb", channels: 3,
            density: 72, hasAlpha: false, depth: "ushort", data16: Uint16Array.from(samples),
            data: Uint8Array.from(samples, value => Math.round(value / 257)) }, { format: "png" }).data;
        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", operator, endpoints, "/out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect(output.depth).toBe("ushort");
        expect(Array.from(output.data16 ?? [])).toEqual([...expected, 65535]);
    });
