import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const method of ["HitAndMiss", "Thinning", "Thicken", "Erode", "Dilate"] as const)
it(`accepts dash as an ignored ${method} kernel cell (sync)`, async () => {
    const pixels = new Uint8Array(16 * 12 * 4);
    for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) {
        const value = (x >= 2 && x <= 12 && y >= 2 && y <= 8) || (x >= 12 && y === 5) ? 255 : 0;
        pixels.set([value, value, value, 255], (y * 16 + x) * 4);
    }
    const input = await sharp(pixels, { raw: { width: 16, height: 12, channels: 4 } }).png().toBuffer();

    const files = new Map([["/in.png", input]]);

    const kernel = method === "Erode" || method === "Dilate" ? "3x3: -,1,- 1,1,1 -,1,-" : "3x3: 0,0,0 -,1,- 1,1,1";
    const outputs: Uint8Array[] = [];
    for (const spelling of ["nan", "-"]) {
        const args = ["/in.png", "-morphology", method, kernel.replaceAll("-", spelling), "/out.png"];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0 });
        outputs.push(decodeImage(files.get("/out.png")!).data);
    }
    expect(outputs[1]).toEqual(outputs[0]);
    // Native ImageMagick counts for the block-and-tail fixture.
    if (method === "HitAndMiss" || method === "Thinning" || method === "Erode") {
        const white = outputs[1]!.filter((value, index) => index % 4 === 0 && value === 255).length;
        expect(white).toBe({ HitAndMiss: 9, Thinning: 71, Erode: 46 }[method]);
    }
});
