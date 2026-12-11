import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        { geometry: "+1+1", x: 1, y: 1 },
        { geometry: " +1+1 ", x: 1, y: 1 },
        { geometry: "+1 +1", x: 1, y: 1 },
        { geometry: "  +1  +1  ", x: 1, y: 1 },
        { geometry: " -1 -2 ", x: -1, y: -2 },
        { geometry: "5x3+1 +1", x: 1, y: 1 },
    ])(`honors spaces in roll offsets $geometry, sync`, async ({ geometry, x, y }) => {
        const pixels = Array.from({ length: 15 }, (_, i) => (i + 1) * 10);
        const input = await sharp(Uint8Array.from(pixels.flatMap(v => [v, v, v])), { raw: { width: 5, height: 3, channels: 3 } }).png().toBuffer();
        const files = new Map([["input.png", input]]);

        const args = ["input.png", "-repage", "10x9+2+3", "-roll", geometry, "out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([5, 3]);
        expect(output.virtualCanvas).toEqual({ width: 10, height: 9, x: 2, y: 3 });
        const expected = pixels.map((_, i) => pixels[((Math.floor(i / 5) - y) % 3 + 3) % 3 * 5 + ((i % 5 - x) % 5 + 5) % 5]!);
        expect([...output.data]).toEqual(expected.flatMap(v => [v, v, v, 255]));
    });
