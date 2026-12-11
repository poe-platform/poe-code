import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

for (const bpp of [1, 4, 8]) for (const count of [0, 2 ** bpp, 2 ** bpp + 1]) {

        it(`validates a ${bpp}-bit BMP declaring ${count} colors (sync)`, async () => {
            // Every declared entry is present; pixels reference only legal indices 0 and 1.
            const offset = 54 + (count || 2 ** bpp) * 4;
            const input = Buffer.alloc(offset + 4);
            input.write("BM");
            input.writeUInt32LE(input.length, 2);
            input.writeUInt32LE(offset, 10);
            input.writeUInt32LE(40, 14);
            input.writeInt32LE(2, 18);
            input.writeInt32LE(1, 22);
            input.writeUInt16LE(1, 26);
            input.writeUInt16LE(bpp, 28);
            input.writeUInt32LE(4, 34);
            input.writeUInt32LE(count, 46);
            input.set([0x11, 0x22, 0x33, 0, 0x44, 0x55, 0x66, 0], 54);
            input.set(bpp === 8 ? [0, 1] : [bpp === 4 ? 0x01 : 0x40], offset);
            const keep = Buffer.from("keep");

            const files = new Map<string, Uint8Array>([["/in.bmp", input], ["/out.png", keep]]);

            const args = ["/in.bmp", "/out.png"];
            const result = runConvertCliSync(args, files);
            const valid = count <= 2 ** bpp;
            expect(result.exitCode).toBe(valid ? 0 : 1);
            const output = files.get("/out.png")!;
            if (valid) expect(Array.from(decodeImage(output).data)).toEqual([0x33, 0x22, 0x11, 255, 0x66, 0x55, 0x44, 255]);
            else expect(Array.from(output)).toEqual(Array.from(keep));
        });

}
