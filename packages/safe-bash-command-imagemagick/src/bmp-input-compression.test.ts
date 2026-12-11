import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

const fixture = "Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAESIzRFVmAACqu8zd7v8AAA==";

for (const compression of [0, 1, 2, 3, 6, 88])

    it(`validates 24-bit BMP compression ${compression} (sync)`, async () => {
        const input = Buffer.from(fixture, "base64"), keep = new TextEncoder().encode("keep");
        input.writeUInt32LE(compression, 30);
        const files = new Map<string, Uint8Array>([["/in.bmp", input], ["/out.png", keep]]);

        const args = ["/in.bmp", "/out.png"];

        const result = runConvertCliSync(args, files);
        const valid = compression === 0;
        expect(result.exitCode).toBe(valid ? 0 : 1);
        const output = files.get("/out.png")!;
        if (valid) {
            const decoded = decodeImage(output);
            expect([decoded.width, decoded.height]).toEqual([2, 2]);
            expect(Array.from(decoded.data)).toEqual([
                0xcc, 0xbb, 0xaa, 255, 0xff, 0xee, 0xdd, 255,
                0x33, 0x22, 0x11, 255, 0x66, 0x55, 0x44, 255
            ]);
        } else {
            expect(result.stderr).toContain("BMP");
            expect(output).toEqual(keep);
        }
    });
