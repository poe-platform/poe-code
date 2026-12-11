import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI headers and big-endian RGBA16 samples.

    for (const destination of ["-", "/sheet.png"]) {
        it.each<{ colors: string[]; options: string[]; depth: number; type: number; hex: string; coder?: string }>([
            { colors: ["red", "blue"], options: [], depth: 1, type: 3, hex: "ffff00000000ffff00000000ffffffff" },
            { colors: ["red", "blue"], options: [], coder: "png32", depth: 8, type: 6, hex: "ffff00000000ffff00000000ffffffff" },
            { colors: ["red", "blue"], options: [], coder: "png64", depth: 16, type: 6, hex: "ffff00000000ffff00000000ffffffff" },
            { colors: ["black", "white"], options: [], depth: 1, type: 0, hex: "000000000000ffffffffffffffffffff" },
            { colors: ["red", "blue"], options: ["-type", "Grayscale"], depth: 16, type: 0, hex: "367036703670ffff127b127b127bffff" },
            { colors: ["#123456789abc", "#101120213031"], options: [], depth: 16, type: 2, hex: "123456789abcffff101120213031ffff" },
            { colors: ["#123456789abc7654", "#1011202130314012"], options: [], depth: 16, type: 6, hex: "123456789abc76541011202130314012" }
        ])(`sync ${destination}: selects PNG representation for $colors $options $coder`, async ({ colors, options, depth, type, hex, coder = "png" }) => {
            const args = ["-background", "none", ...colors.map(color => `xc:${color}`), "-geometry", "+0+0", "-tile", "2x1", ...options, `${coder}:${destination}`];

            const files = new Map<string, Uint8Array>();
            let output: Uint8Array;
            {
                const result = runMontageCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = destination === "-" ? result.stdoutBytes! : files.get(destination)!;
            }
            const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
            expect([header.getUint32(16), header.getUint32(20), output[24], output[25], output[28]]).toEqual([2, 1, depth, type, 0]);
            const image = decodeImage(output);
            const samples = image.data16 ?? Uint16Array.from(image.data, value => value * 257);
            const rgba = Buffer.alloc(samples.length * 2);
            samples.forEach((value, index) => rgba.writeUInt16BE(value, index * 2));
            expect(rgba.toString("hex")).toBe(hex);
        });
    }
