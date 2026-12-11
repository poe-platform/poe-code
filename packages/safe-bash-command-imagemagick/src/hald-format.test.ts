import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI retains HALD as a decode-only source format.

    it.each([
        { argv: ["hald:2", "-"], error: true },
        { argv: ["hald:2", "-write", "-", "null:"], error: true },
        { argv: ["hald:2", "-format", "%m|%f|%wx%h", "info:"], text: "HALD|2|8x8" },
        { argv: ["HALD:3", "-format", "%m|%f|%wx%h", "info:"], text: "HALD|3|27x27" },
        { argv: ["hald:2", "-crop", "4x1+0+0", "+repage", "-depth", "8", "-endian", "MSB", "rgb:-"], hex: "000000550000aa0000ff0000" },
        { argv: ["hald:2", "png:-"], png: true },
        { argv: ["hald:2", "/lut.png"], file: "/lut.png", png: true },
    ])(`sync: retains HALD source metadata for $argv`, async ({ argv, error, text, hex, png, file }) => {

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes
            : new TextEncoder().encode(typeof result.stdout === "string" ? result.stdout : "");
        expect(result.exitCode).toBe(error ? 1 : 0);
        if (error) {
            expect(result.stderr).toContain("no encode delegate for this image format 'HALD'");
            expect(bytes.length).toBe(0);
        } else {
            expect(result.stderr).toBe("");
            if (text !== undefined) expect(new TextDecoder().decode(bytes)).toBe(text);
            if (hex !== undefined) expect(Buffer.from(bytes).toString("hex")).toBe(hex);
            if (png) {
                const encoded = file ? files.get(file)! : bytes;
                expect(decodeImage(encoded)).toMatchObject({ format: "png", width: 8, height: 8 });
            }
        }
    });
