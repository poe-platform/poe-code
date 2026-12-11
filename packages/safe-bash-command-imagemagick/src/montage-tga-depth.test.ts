import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// Header and displayed RGBA verified with ImageMagick 7.1.2-35 Q16-HDRI and Pillow.

    for (const destination of ["-", "/sheet.tga"] as const) {
        it.each([
            { depth: 5, bits: 16, pixels: "31527bff947352ff000000ffffffffff" },
            { depth: 8, bits: 24, pixels: "345678ff987654ff000000ffffffffff" }
        ])(`sync ${destination}: writes montage TGA depth $depth`, async ({ depth, bits, pixels }) => {
            const args = ["xc:#345678", "xc:#987654", "xc:black", "xc:white", "-tile", "2x2", "-geometry", "+0+0", "-depth", String(depth), `tga:${destination}`];

            const files = new Map<string, Uint8Array>();
            let output: Uint8Array;
            {
                const result = runMontageCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = destination === "-" ? result.stdoutBytes!
                    : files.get(destination)!;
            }
            expect(output[2]).toBe(2);
            expect([...output.subarray(8, 18)]).toEqual([0, 0, 0, 0, 2, 0, 2, 0, bits, 0x20]);
            expect(output.length).toBe(18 + 4 * bits / 8);
            const image = decodeImage(output);
            expect({ width: image.width, height: image.height }).toEqual({ width: 2, height: 2 });
            expect(Buffer.from(image.data).toString("hex")).toBe(pixels);
        });
    }
