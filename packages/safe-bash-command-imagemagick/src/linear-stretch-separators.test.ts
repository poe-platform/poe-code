import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// RGB samples from the 7x1 native ImageMagick 7.1.2-35 Q16-HDRI repro.
const pixels = [
    [10, 140, 45], [10, 140, 45], [90, 60, 110], [105, 195, 130],
    [165, 45, 180], [200, 80, 220], [200, 80, 220],
];

    for (const separator of [",", "/"]) {
        it.each(["1x2", "1x1", "10x20%", "10%x20%", "0x0"])(`accepts ${separator} linear-stretch separators for %s via sync`, async (geometry) => {
            const input = encodeImage({ width: 7, height: 1, format: "png", space: "srgb", channels: 3,
                density: 72, hasAlpha: false, depth: "uchar",
                data: Uint8Array.from(pixels.flatMap(pixel => [...pixel, 255])) }, { format: "png" }).data;
            let reference: Uint8Array | undefined;
            for (const currentSeparator of ["x", separator]) {
                const files = new Map([["/in.png", input]]);

                const argv = ["/in.png", "-linear-stretch", geometry.replace("x", currentSeparator), "/out.png"];

                const result = runConvertCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                const output = decodeImage(files.get("/out.png")!);
                expect([output.width, output.height]).toEqual([7, 1]);
                if (geometry === "1x2") expect([...output.data.slice(8, 11)]).toEqual([112, 0, 224]);
                if (currentSeparator === "x") reference = output.data;
                else expect(output.data).toEqual(reference);
            }
        });
    }
