import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// Headers and RGBA samples verified against ImageMagick 7.1.2-35 Q16-HDRI.

    for (const columns of [1, 2])
    for (const destination of ["-", "/sheet.tif"] as const) {
        it.each([
            { options: [], header: "49492a00" },
            { options: ["-endian", "LSB"], header: "49492a00" },
            { options: ["-endian", "MSB"], header: "4d4d002a" }
        ])(`sync ${destination} ${columns} columns: writes readable montage TIFF with $options`, async ({ options, header }) => {
            const args = ["xc:red", "xc:blue", "-tile", `${columns}x1`, "-geometry", "+0+0", "-depth", "8", ...options, `tiff:${destination}`];

            const files = new Map<string, Uint8Array>();
            let output: Uint8Array;
            {
                const result = runMontageCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = destination === "-" ? result.stdoutBytes!
                    : files.get(destination)!;
            }
            expect(Buffer.from(output.subarray(0, 4)).toString("hex")).toBe(header);
            for (let page = 0; page < 2 / columns; page++) {
                const image = decodeImage(output, { page });
                expect({ width: image.width, height: image.height }).toEqual({ width: columns, height: 1 });
                expect(image.pages ?? 1).toBe(2 / columns);
                expect(Buffer.from(image.data).toString("hex")).toBe(
                    columns === 2 ? "ff0000ff0000ffff" : page === 0 ? "ff0000ff" : "0000ffff"
                );
            }
        });
    }
