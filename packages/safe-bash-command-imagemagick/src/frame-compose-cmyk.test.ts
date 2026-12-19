import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete RGBA8 rasters from ImageMagick 7.1.2-35 Q16-HDRI.
// Xor uses straight color channels, normalized by the resulting alpha.

    it.each([
        ["CMYK", "Multiply", "1x1+0+0", "620814d87ec9032c65e70e395b628a3c7bebcc09ffa0239b7a415184be53871d"],
        ["CMYK", "Xor", "2x2+1+1", "e208214678164ddc5cf95a2bf0511b77a284725616eeac87da461648a53a842c"],
        ["CMYK", "Copy", "1x1+0+0", "eb076f7193eec5defcdd257581a4a756c43e2acb539a75910a6b051c0cba7f73"],
        ["CMYK", "Over", "1x1+0+0", "740cf13aa593b1f50974d518e4e316fdc4d83f0a37829d2c940116941c529937"],
        ["sRGB", "Multiply", "1x1+0+0", "c8e9f40b2e40830897ae156715ee9cbdc78b616d3de51fe2aa20c5e69906ea77"],
    ])(`sync: matches native %s %s frame %s`, async (space, compose, frame, hash) => {
        const argv = ["xc:#4080c080", "-alpha", "On", "-colorspace", space!, "-mattecolor", "#20402040",
            "-compose", compose!, "-frame", frame!, "-colorspace", "sRGB", "-depth", "8", "rgba:-"];

        const files = new Map<string, Uint8Array>();
        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    });
