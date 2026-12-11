import { expect, it } from "vitest";
import { readMiffHeader } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including rereading the saved MIFF frames.

for (const output of ["info", "miff"] as const)
it.each([
    { name: "Add", operation: ["-complex", "Add"], expected: "32:0.517647;32:0.133333;" },
    { name: "Conjugate", operation: ["-complex", "Conjugate"], expected: "32:0.258824;32:-0.0666667;" },
    { name: "Conjugate with RLE", operation: ["-complex", "Conjugate", "-compress", "RLE"], expected: "32:0.258824;32:-0.0666667;" },
    { name: "later depth override", operation: ["-complex", "Add", "-depth", "16"], expected: "16:0.517647;16:0.133333;" },
    { name: "unchanged inputs", operation: [], expected: "8:0.258824;8:0.0666667;" }
])(`sync: complex $name depth in ${output}`, async ({ operation, expected }) => {
    const files = new Map<string, Uint8Array>([
        ["/a.ppm", Buffer.from("P3\n2 1\n255\n66 23 41 19 110 221\n")],
        ["/b.ppm", Buffer.from("P3\n1 2\n255\n17 67 93 208 112 49\n")],
        ["/out.miff", Buffer.from("KEEP")]
    ]);

    const format = ["-format", "%z:%[fx:r];", "info:"];
    let actual = "";
    for (const argv of output === "info" ? [["/a.ppm", "/b.ppm", ...operation, ...format]]
        : [["/a.ppm", "/b.ppm", ...operation, "/out.miff"]]) {

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        actual += result.stdout;
    }
    if (output === "miff") {
        const bytes = files.get("/out.miff")!;
        const samples = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        actual = [0, 1].map(page => {
            const { metadata, offset } = readMiffHeader(bytes, page);
            expect([metadata.width, metadata.height]).toEqual(page === 0 ? [2, 1] : [1, 2]);
            const depth = metadata.bitsPerSample;
            const red = metadata.depth === "float" ? samples.getFloat32(offset)
                : depth === 32 ? samples.getUint32(offset) / 4294967295
                : depth === 16 ? samples.getUint16(offset) / 65535 : samples.getUint8(offset) / 255;
            return `${depth}:${Number(red.toPrecision(6))};`;
        }).join("");
    }
    expect(actual).toBe(expected);
});
