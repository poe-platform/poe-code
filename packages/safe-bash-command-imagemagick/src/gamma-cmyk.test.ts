import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: PNG64 output decoded as RGBA16 after CMYK -> sRGB.

    it.each([
        { operations: [], expected: [0x4040, 0x8080, 0xc0c0, 0x8080] },
        { operations: ["-gamma", "2"], expected: [0x17a0, 0x366b, 0x80c1, 0xb55f] },
        { operations: ["+gamma", "2"], expected: [0x858a, 0xd5aa, 0xf05f, 0x4081] },
        { operations: ["-channel", "Black", "+channel"], expected: [0x4040, 0x8080, 0xc0c0, 0x8080] },
        { operations: ["-channel", "Black", "-gamma", "2", "+channel"], expected: [0x2aeb, 0x55d6, 0x80c1, 0x8080] },
        { operations: ["-channel", "Black", "+gamma", "2", "+channel"], expected: [0x5020, 0xa03f, 0xf05f, 0x8080] },
    ])(`sync: applies CMYK gamma $operations before sRGB output`, async ({ operations, expected }) => {
        const args = ["xc:#4080c080", "-colorspace", "CMYK", ...operations, "-colorspace", "sRGB", "PNG64:/out.png"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = decodeImage(files.get("/out.png")!);
        expect(Array.from(output.data16 ?? [])).toEqual(expected);
    });
