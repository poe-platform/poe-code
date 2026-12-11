import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a.ppm -linear-stretch 1x1 <output options>.
const input = new TextEncoder().encode(`P3
4 2
255
19 61 200 91 125 39 120 85 65 198 183 17
213 210 98 220 90 179 67 85 190 141 184 70
`);
const cases = [
    {
        name: "16-bit RGB",
        output: ["-endian", "MSB", "-depth", "16", "rgb:/out"],
        expected: Buffer.from("00000000fb5834ac72a50000698829bd0549f7b3dc5c0000ffffffff416effff32dad51108ee29bde91e8fcede2e0e66", "hex"),
    },
    {
        name: "red mean",
        output: ["-format", "%[fx:mean.r]", "info:/out"],
        expected: Buffer.from("0.522776"),
    },
    {
        name: "8-bit RGB",
        output: ["-endian", "MSB", "-depth", "8", "rgb:/out"],
        expected: Buffer.from("0000fa347200692a05f7dc00ffff41ff33d4092ae88fdd0e", "hex"),
    },
];

    it.each(cases)(`sync: preserves fractional linear stretch values in $name`, async ({ output, expected }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/a.ppm", input], ["/out", keep]]);

        const argv = ["/a.ppm", "-linear-stretch", "1x1", ...output];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const actual = files.get("/out")!;
        expect(actual).toEqual(new Uint8Array(expected));
    });
