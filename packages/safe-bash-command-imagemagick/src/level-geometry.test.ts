import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const operator of ["-level", "+level"] as const) {

        it.each(["20x70%", "20%,70%", "20%x70%", "13107x45874.5", "13107,45874.5"])(`reads both endpoints for ${operator} %s via sync`, async (endpoints) => {
            const input = await sharp(Uint8Array.from([100, 150, 200]), {
                raw: { width: 1, height: 1, channels: 3 }
            }).png().toBuffer();
            const files = new Map([["/input.png", input]]);

            const command = ["/input.png", operator, endpoints, "/out.png"];
            const result = runConvertCliSync(command, files);
            expect(result).toMatchObject({ exitCode: 0 });
            const output = files.get("/out.png")!;
            // Native ImageMagick Q16 reference pixels for both endpoint spellings.
            expect([...decodeImage(output).data]).toEqual(operator === "-level"
                ? [0x62, 0xc6, 0xff, 255]
                : [0x65, 0x7e, 0x97, 255]);
        });

}
