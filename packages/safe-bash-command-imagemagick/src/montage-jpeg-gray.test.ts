import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    for (const conversion of [["-type", "Grayscale"], ["-type", "Bilevel"], ["-colorspace", "Gray"], ["-type", "Grayscale", "-background", "red", "-geometry", "+1+1"], []]) {
        it(`sync: montage JPEG ${conversion.join(" ") || "color control"}`, async () => {
            const pixels = Uint8Array.from({ length: 24 * 16 * 3 }, (_, index) => {
                const x = Math.floor(index / 3) % 24, y = Math.floor(index / 72);
                return [(x * 23) % 256, (y * 29) % 256, ((x + y) * 37) % 256][index % 3]!;
            });
            const input = Buffer.concat([Buffer.from("P6\n24 16\n255\n"), pixels]);

            const files = new Map([["/in.ppm", input as Uint8Array]]);
            const args = ["montage", "/in.ppm", "-geometry", "+0+0", "-tile", "1x1", ...conversion, "jpeg:-"];

            const result = runMagickCliSync(args, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
            let frame: Uint8Array | undefined;
            for (let offset = 2; offset < output.length;) {
                const marker = output[offset + 1]!, length = output[offset + 2]! * 256 + output[offset + 3]!;
                expect(marker).not.toBe(0xc2);
                if (marker === 0xc0) frame = output.subarray(offset + 4, offset + 2 + length);
                if (marker === 0xda) break;
                offset += length + 2;
            }
            const coloredBorder = conversion.includes("red");
            const components = conversion.length && !coloredBorder ? 1 : 3;
            expect(frame?.[5]).toBe(components);
            for (let component = 0; component < components; component++) expect(frame?.[7 + component * 3]).toBe(0x11);
            expect(decodeImage(output)).toMatchObject({ width: coloredBorder ? 26 : 24, height: coloredBorder ? 18 : 16, channels: components, space: components === 1 ? "b-w" : "srgb" });
        });
    }
