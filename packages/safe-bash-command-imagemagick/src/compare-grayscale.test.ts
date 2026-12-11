import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runCompareCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI references: identical intensities encoded as P5/P6.
const cases = [
    { format: "pgm", identical: true, lime: false, changed: [212, 212, 212] },
    { format: "pgm", identical: false, lime: false, changed: [32, 32, 32] },
    { format: "ppm", identical: false, lime: false, changed: [201, 8, 32] },
    { format: "pgm", identical: false, lime: true, changed: [0, 0, 0] },
    { format: "ppm", identical: false, lime: true, changed: [0, 255, 0] },
];

    for (const { format, identical, lime, changed } of cases) {
        it(`preserves ${format} compare colors: sync, identical=${identical}, lime=${lime}`, async () => {
            const inputs = [40, identical ? 40 : 200].map(value => Uint8Array.from([
                ...new TextEncoder().encode(`P${format === "pgm" ? 5 : 6}\n4 2\n255\n`),
                ...[10, 20, 30, value, 50, 60, 70, 80].flatMap(pixel => format === "pgm" ? [pixel] : [pixel, pixel, pixel]),
            ]));
            const files = new Map([[`a.${format}`, inputs[0]!], [`b.${format}`, inputs[1]!]]);

            const argv = ["-metric", "RMSE", ...(lime ? ["-highlight-color", "lime"] : []), `a.${format}`, `b.${format}`, "diff.ppm"];
            let result;
            {
                result = runCompareCliSync(argv, files);
            }
            expect(result).toEqual({ exitCode: identical ? 0 : 1, stdout: "", stderr: identical ? "0 (0)" : "14538.1 (0.221837)" });
            const read = (name: string) => files.get(name)!;
            const image = decodeImage(await read("diff.ppm"));
            expect([image.width, image.height]).toEqual([4, 2]);
            expect([...image.data]).toEqual([206, 208, 210, 212, 214, 216, 218, 220]
                .flatMap((value, index) => [...(index === 3 ? changed : [value, value, value]), 255]));
            expect(await read(`a.${format}`)).toEqual(inputs[0]);
            expect(await read(`b.${format}`)).toEqual(inputs[1]);
        });
    }

    it(`preserves default 16-bit grayscale comparison samples: sync`, async () => {
        // Native Q16-HDRI output retains low bits: 52628, 54067, 58428, 60872, 63428, 64716.
        const input = Uint8Array.from(Buffer.from("50350a3320320a36353533350a03e820017531a4eed6d8f002", "hex"));
        const expected = Uint8Array.from(Buffer.from("50350a3320320a36353533350acd94d333e43cedc8f7c4fccc", "hex"));
        const files = new Map([["hi.pgm", input]]);

        const argv = ["-metric", "RMSE", "hi.pgm", "hi.pgm", "diff.pgm"];
        let result;
        {
            result = runCompareCliSync(argv, files);
        }
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "0 (0)" });
        expect(files.get("diff.pgm")).toEqual(expected);
        expect(files.get("hi.pgm")).toEqual(input);
    });
