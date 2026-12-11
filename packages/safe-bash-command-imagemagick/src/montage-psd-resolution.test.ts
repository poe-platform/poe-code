import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 omits ResolutionInfo by default, for both composite and layer.

    for (const destination of ["-", "/sheet.psd"] as const) {
        it.each([
            { name: "default", options: [], resolution: undefined },
            { name: "explicit PPI", options: ["-units", "PixelsPerInch", "-density", "90x120"], resolution: { x: 90, y: 120, unit: "inch" } },
            { name: "density without units", options: ["-density", "90x120"], resolution: { x: 90, y: 120, unit: "inch" } }
        ])(`sync ${destination}: preserves $name PSD resolution`, async ({ options, resolution }) => {
            const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", "-depth", "8", ...options, `psd:${destination}`];

            const files = new Map<string, Uint8Array>();
            let output: Uint8Array;
            {
                const result = runMontageCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = destination === "-" ? result.stdoutBytes!
                    : files.get(destination)!;
            }
            const bytes = Buffer.from(output);
            expect(bytes.readUInt32BE(30)).toBe(resolution ? 28 : 0);
            for (const page of [0, 1]) {
                const image = decodeImage(bytes, { page });
                expect(image.resolution).toEqual(resolution);
                expect(image.density).toBe(resolution?.x ?? 72);
                expect(image).toMatchObject({ width: 2, height: 1, pages: 2 });
                expect(Array.from(image.data)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
            }
        });
    }
