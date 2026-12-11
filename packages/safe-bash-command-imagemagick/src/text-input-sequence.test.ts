import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Sequence and geometry expectations match ImageMagick 7.1.2-35 Q16-HDRI.

    for (const coder of ["label", "caption"] as const) {
        it.each([
            { operation: "read", suffix: ["-format", "%p/%n:%m;", "info:"], expected: `0/2:XC;1/2:${coder.toUpperCase()};` },
            { operation: "append", suffix: ["+append", "-format", "%wx%h", "info:"], expected: "70x64" },
            { operation: "pixels", suffix: ["+append", "out.png"], expected: "" }
        ])(`sync: keeps same-size ${coder} inputs separate ($operation)`, async ({ suffix, expected, operation }) => {

            const files = new Map<string, Uint8Array>();
            const args = ["-pointsize", "12", "-size", "35x64", "xc:red", `${coder}:Hi`, ...suffix];

            const result = runMagickCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
            if (operation === "pixels") {
                const image = decodeImage(files.get("out.png")!);
                expect([image.width, image.height]).toEqual([70, 64]);
                expect(image.data.every((sample, index) => Math.floor(index / 4) % image.width >= 35
                    || sample === [255, 0, 0, 255][index % 4])).toBe(true);
                expect(image.data.some((sample, index) => Math.floor(index / 4) % image.width >= 35
                    && index % 4 < 3 && sample < 255)).toBe(true);
                expect([...image.data.subarray(35 * 4, 36 * 4)]).toEqual([255, 255, 255, 255]);
            }
        });
    }
