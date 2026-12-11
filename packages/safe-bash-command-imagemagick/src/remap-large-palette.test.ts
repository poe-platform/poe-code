import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([false, true])(`sync: uses the entire remap palette with dithering %s`, async dither => {
        for (const count of [256, 1024]) for (const reverse of [false, true]) {
            const colors = Array.from({ length: count }, (_, i) => [i % 256, 0, Math.floor(i / 256), 255]);
            colors.push([0, 255, 0, 255]);
            if (reverse) colors.reverse();
            const palette = await sharp(Uint8Array.from(colors.flat()), { raw: { width: colors.length, height: 1, channels: 4 } }).png().toBuffer();
            const input = await sharp(new Uint8Array([0, 255, 0, 255, 0, 254, 0, 255]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
            const files = new Map([["input.png", input], ["palette.png", palette]]);

            const argv = ["input.png", ...(dither ? ["-dither", "FloydSteinberg"] : ["+dither"]), "-remap", "palette.png", "out.png"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("out.png")!;
            expect(Array.from(decodeImage(output).data)).toEqual([0, 255, 0, 255, 0, 255, 0, 255]);
        }
    });
