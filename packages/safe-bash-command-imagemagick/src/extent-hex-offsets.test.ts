import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        { gravity: "NorthWest", red: [6, 7, 8, 11, 12, 13] },
        { gravity: "Center", red: [12, 13, 14, 17, 18, 19] },
        { gravity: "SouthEast", red: [6, 7, 8, 11, 12, 13] }
    ])(`preserves extent dimensions and hexadecimal offsets at $gravity via sync`, async ({ gravity, red }) => {
        const pixels = Uint8Array.from(Array.from({ length: 20 }, (_, i) => [i, 0, 0, 255]).flat());
        const input = await sharp(pixels, { raw: { width: 5, height: 4, channels: 4 } }).png().toBuffer();
        for (const geometry of ["3x2+1+1", "3x2+0x1+0x1"]) {
            const files = new Map([["in.png", input]]);

            const args = ["in.png", "-background", "white", "-gravity", gravity, "-extent", geometry, "PNG24:out.png"];
            {
                const result = runMagickCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            }
            const output = decodeImage(files.get("out.png")!);
            expect([output.width, output.height]).toEqual([3, 2]);
            expect(output.data).toEqual(Uint8Array.from(red.flatMap(value => [value, 0, 0, 255])));
        }
    });
