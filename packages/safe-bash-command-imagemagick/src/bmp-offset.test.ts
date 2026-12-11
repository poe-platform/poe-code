import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

// ImageMagick recovers offsets inside the file header only at or above the DIB size.
const fixtures = [39, 40, 53, 54, 70, 71];

for (const fixture of fixtures)

    it(`validates BMP pixel offsets: ${fixture} (sync)`, async () => {
        const input = Buffer.from("Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAESIzRFVmAACqu8zd7v8AAA==", "base64"), keep = new TextEncoder().encode("keep");
        input.writeUInt32LE(fixture, 10);
        const files = new Map<string, Uint8Array>([["/in.bmp", input], ["/out.png", keep]]);

        const args = ["/in.bmp", "/out.png"];
        const result = runConvertCliSync(args, files);
        const valid = fixture >= 40 && fixture <= 54;
        expect(result.exitCode).toBe(valid ? 0 : 1);
        const output = files.get("/out.png")!;
        if (valid) {
            const decoded = decodeImage(output);
            expect([decoded.width, decoded.height]).toEqual([2, 2]);
            const rows = [[0xcc, 0xbb, 0xaa, 255, 0xff, 0xee, 0xdd, 255], [0x33, 0x22, 0x11, 255, 0x66, 0x55, 0x44, 255]];
            expect(Array.from(decoded.data)).toEqual(rows.flat());
        } else expect(output).toEqual(keep);
    });
