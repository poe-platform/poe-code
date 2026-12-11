import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI keeps 32-bit DIB entries even with Zip compression.

    for (const destination of ["-", "/sheet.ico"]) {
        it.each([
            { size: 32, options: ["-compress", "Zip"] },
            { size: 256, options: ["-compress", "Zip"] },
            { size: 32, options: ["-compress", "None"] },
            { size: 32, options: ["-compress", "zIp"] },
            { size: 32, options: ["-compress", "Zip", "+compress"] }
        ])(`sync ${destination}: writes a $size pixel DIB icon with $options`, async ({ size, options }) => {
            const args = ["-size", `${size}x${size}`, "xc:red", "-tile", "1x1", "-geometry", "+0+0", ...options, `ico:${destination}`];

            const files = new Map<string, Uint8Array>();
            let output: Uint8Array;
            {
                const result = runMontageCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = destination === "-" ? result.stdoutBytes! : files.get(destination)!;
            }
            const directory = new DataView(output.buffer, output.byteOffset, output.byteLength);
            expect([...output.subarray(0, 6)]).toEqual([0, 0, 1, 0, 1, 0]);
            expect([...output.subarray(6, 10)]).toEqual([size % 256, size % 256, 0, 0]);
            expect(directory.getUint16(10, true)).toBe(1);
            expect(directory.getUint16(12, true)).toBe(32);
            const length = directory.getUint32(14, true), offset = directory.getUint32(18, true);
            expect(offset).toBe(22);
            expect(length).toBe(40 + size * size * 4 + Math.ceil(size / 32) * 4 * size);
            expect(offset + length).toBe(output.length);
            expect(directory.getUint32(offset, true)).toBe(40);
            expect(directory.getInt32(offset + 4, true)).toBe(size);
            expect(directory.getInt32(offset + 8, true)).toBe(size * 2);
            expect(directory.getUint16(offset + 12, true)).toBe(1);
            expect(directory.getUint16(offset + 14, true)).toBe(32);
            expect(directory.getUint32(offset + 16, true)).toBe(0);
            const image = decodeImage(output);
            expect([image.width, image.height]).toEqual([size, size]);
            for (const x of [0, size - 1]) {
                const pixel = (Math.floor(size / 2) * size + x) * 4;
                expect([...image.data.subarray(pixel, pixel + 4)]).toEqual([255, 0, 0, 255]);
            }
        });
    }
