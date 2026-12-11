import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, -depth 8 rgb:-.
const cases = [
    { name: "mask retained", operations: ["-write-mask", "/mask.pgm", "-blur", "1x1"], pixels: [0, 51, 255, 0, 0, 255, 0, 51, 255] },
    { name: "mask removed", operations: ["-write-mask", "/mask.pgm", "-blur", "1x1", "+write-mask"], pixels: [0, 51, 255, 0, 0, 255, 0, 51, 255] },
    { name: "unmasked", operations: ["-blur", "1x1"], pixels: [0, 71, 184, 0, 71, 184, 0, 71, 184] },
    { name: "Gaussian", operations: ["-write-mask", "/mask.pgm", "-gaussian-blur", "1x1"], pixels: [0, 70, 255, 0, 0, 255, 0, 70, 255] },
];

it.each(cases)(`clips each blur pass at protected pixels (sync, $name)`, async ({ operations, pixels }) => {
    const files = new Map([
        ["/input.ppm", Buffer.concat([Buffer.from("P6\n3 3\n255\n"), Buffer.from([0, 0, 255, 0, 0, 255, 0, 0, 255].flatMap(value => [value, value, value]))])],
        ["/mask.pgm", Buffer.concat([Buffer.from("P5\n3 3\n255\n"), Buffer.from([255, 0, 255, 255, 255, 255, 255, 0, 255])])],
    ]);

    const tokens = ["/input.ppm", ...operations, "-depth", "8", "rgb:/out.rgb"];
    {
        const result = runConvertCliSync(tokens, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    }
    const output = files.get("/out.rgb")!;
    expect([...output]).toEqual(pixels.flatMap(value => [value, value, value]));
});
