import { expect, it } from "vitest";
import sharp, { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync, runIdentifyCliSync } from "./index.js";

const methods = [
    ["lzw", "LZW"], ["deflate", "Zip"], ["jpeg", "JPEG"], ["none", "None"], ["packbits", "RLE"]
] as const;

    it.each(["lsb", "msb"] as const)(`reports each TIFF's compression through both property spellings (sync, %s)`, async endian => {
        const files = new Map<string, Uint8Array>();

        const image = decodeImage(sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).png().toBufferSync());
        for (const [compression] of methods) {
            const bytes = encodeImage(image, { format: "tiff", tiffCompression: compression, tiffEndian: endian }).data;
            const path = `/${compression}.tif`;
            files.set(path, bytes);

        }
        const args = ["-format", "%f: %C %[compression]\n", ...files.keys()];

        const result = runIdentifyCliSync(args, files);
        expect(result).toEqual({
            exitCode: 0, stderr: "",
            stdout: methods.map(([method, name]) => `${method}.tif: ${name} ${name}\n`).join("")
        });
    });

it("keeps an explicit output compression setting ahead of input TIFF metadata", () => {
    const bytes = sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } })
        .tiff({ compression: "lzw" }).toBufferSync();
    expect(runConvertCliSync(["in.tif", "-compress", "None", "-format", "%C|%[compression]", "info:"], new Map([["in.tif", bytes]])))
        .toEqual({ exitCode: 0, stdout: "None|None", stderr: "" });
});
