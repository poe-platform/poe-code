import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    // Native ImageMagick pixels for a 5x4 grid numbered 0–19.
    it.each([
        { geometry: "3x2+0.5+0.5", gravity: "southeast", values: [12, 13, 14, 17, 18, 19] },
        { geometry: "3x2-0.5-0.5", gravity: "southeast", values: [12, 13, 14, 17, 18, 19] },
        { geometry: "3x2+1.5+1.5", gravity: "southeast", values: [6, 7, 8, 11, 12, 13] },
        { geometry: "3x2-1.5-1.5", gravity: "southeast", values: [18, 19, 255, 255, 255, 255] },
        { geometry: "3x2+0+0", gravity: "southeast", values: [12, 13, 14, 17, 18, 19] },
        { geometry: "3x2+1+1", gravity: "southeast", values: [6, 7, 8, 11, 12, 13] },
        { geometry: "3x2+0.5+0.5", gravity: "northwest", values: [0, 1, 2, 5, 6, 7] },
        { geometry: "3x2-0.5-0.5", gravity: "northwest", values: [0, 1, 2, 5, 6, 7] },
        { geometry: "3x2+0.5+0.5", gravity: "center", values: [6, 7, 8, 11, 12, 13] },
        { geometry: "3x2-0.5-0.5", gravity: "center", values: [6, 7, 8, 11, 12, 13] }
    ])(`resolves extent $geometry with $gravity gravity via sync`, async ({ geometry, gravity, values }) => {
        const pixels = Uint8Array.from({ length: 80 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4));
        const bytes = await sharp(pixels, { raw: { width: 5, height: 4, channels: 4 } }).png().toBuffer();
        const files = new Map([["input.png", bytes]]);

        const args = ["input.png", "-background", "white", "-gravity", gravity, "-extent", geometry, "output.png"];
        {
            const result = runMagickCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        }
        const output = decodeImage(files.get("output.png")!);
        expect([output.width, output.height]).toEqual([3, 2]);
        expect(output.data).toEqual(Uint8Array.from(values.flatMap(value => [value, value, value, 255])));
    });
