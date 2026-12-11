import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

const fixtures = [
  {
    "name": "info",
    "base64": "Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAESIzRFVmAACqu8zd7v8AAA=="
  },
  {
    "name": "core",
    "base64": "Qk0qAAAAAAAAABoAAAAMAAAAAgACAAEAGAARIjNEVWYAAKq7zN3u/wAA"
  }
];

for (const fixture of fixtures) for (const planes of [0, 1, 2])

    it(`validates BMP plane count ${planes}: ${fixture.name} (sync)`, async () => {
        const input = Buffer.from(fixture.base64, "base64"), keep = new TextEncoder().encode("keep");
        input.writeUInt16LE(planes, fixture.name === "core" ? 22 : 26);
        const files = new Map<string, Uint8Array>([["/in.bmp", input], ["/out.png", keep]]);

        const args = ["/in.bmp", "/out.png"];
        const result = runConvertCliSync(args, files);
        const valid = planes === 1;
        expect(result.exitCode).toBe(valid ? 0 : 1);
        const output = files.get("/out.png")!;
        if (valid) {
            const decoded = decodeImage(output);
            expect([decoded.width, decoded.height]).toEqual([2, 2]);
            expect(Array.from(decoded.data)).toEqual([
                0xcc, 0xbb, 0xaa, 255, 0xff, 0xee, 0xdd, 255,
                0x33, 0x22, 0x11, 255, 0x66, 0x55, 0x44, 255
            ]);
        } else expect(output).toEqual(keep);
    });
