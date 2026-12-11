import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

for (const bpp of [1, 4, 8]) for (const rle of bpp === 1 ? [false] : [false, true]) {
    for (const valid of [false, true])

        it(`${valid ? "decodes" : "rejects"} ${bpp}-bit palette indices, RLE=${rle} (sync)`, async () => {
            const input = Buffer.from("424d42000000000000003e00000028000000020000000100000001000800000000000400000000000000000000000200000000000000112233004455660000010000", "hex");
            input.writeUInt16LE(bpp, 28);
            input.writeUInt32LE(bpp === 1 && !valid ? 1 : 2, 46);
            if (rle) {
                input.writeUInt32LE(bpp === 8 ? 1 : 2, 30);
                input.set([2, valid ? 1 : 2, 0, 1], 62);
                if (bpp === 4) input[63] = valid ? 0x01 : 0x12;
            } else input.set(bpp === 8 ? valid ? [0, 1] : [1, 2] : [bpp === 1 ? 0x40 : valid ? 0x01 : 0x12, 0], 62);
            const keep = Buffer.from("keep");

            const files = new Map<string, Uint8Array>([["/in.bmp", input], ["/out.png", keep]]);

            const args = ["/in.bmp", "/out.png"];
            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(valid ? 0 : 1);
            const output = files.get("/out.png")!;
            if (valid) expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe(rle && bpp === 8 ? "665544ff665544ff" : "332211ff665544ff");
            else expect(Array.from(output)).toEqual(Array.from(keep));
        });

}
