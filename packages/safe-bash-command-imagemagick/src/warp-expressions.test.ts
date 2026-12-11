import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["-swirl", "%[fx:60*2]", "120"],
        ["-implode", "%[fx:3/2]", "1.5"],
        ["-wave", "%[fx:1+1]x8", "2x8"],
        ["-swirl", "%[fx:w*10+h]", "97"],
        ["-implode", "%[fx:w/h]", String(9 / 7)],
        ["-wave", "%[fx:h-5]x%[fx:w-1]", "2x8"],
    ])(`expands %s %s before warping via sync`, async (option, expression, literal) => {
        const pixels = Uint8Array.from({ length: 9 * 7 * 4 }, (_, i) =>
            i % 4 === 3 ? 255 : (Math.floor(i / 4) * [37, 91, 53][i % 4]! + 17) % 256);
        const input = await sharp(pixels, { raw: { width: 9, height: 7, channels: 4 } }).png().toBuffer();
        const files = new Map([["/input.png", input]]);

        for (const [value, path] of [[literal, "/literal.png"], [expression, "/expression.png"]]) {
            const args = ["/input.png", option!, value!, `PNG32:${path}`];

            const result = runConvertCliSync(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        }
        const literalImage = decodeImage(files.get("/literal.png")!);
        const expressionImage = decodeImage(files.get("/expression.png")!);
        expect([expressionImage.width, expressionImage.height]).toEqual([9, option === "-wave" ? 11 : 7]);
        expect(expressionImage.data).toEqual(literalImage.data);
    });
