import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const opaque = ["xc:#804020"];
const transparent = ["xc:#80402080", "xc:#98483340", "xc:#80402080", "xc:#00408000", "xc:#99330000", "+append"];
const properties = ["-format", "%[colorspace]|%[channels]|%[fx:u.r]"];
const count = ["-format", "%wx%h/%k"];

// Native ImageMagick 7.1.2-35 Q16-HDRI outputs, including unchanged CMYK controls.

    it.each([
        { name: "sRGB palette", input: opaque, operations: ["+dither", "-colors", "3", ...properties], output: "info:/out", expected: Buffer.from("sRGB|srgb  4.0|0.501961") },
        { name: "discarded black channel", input: opaque, operations: ["+dither", "-colors", "3", "-channel", "K", "-separate", "+channel", "-depth", "8"], output: "gray:/out", expected: Buffer.from([0]) },
        { name: "three distinct colors", input: transparent, operations: ["+dither", "-colors", "3", ...count], output: "info:/out", expected: Buffer.from("5x1/3") },
        { name: "unchanged colorspace", input: opaque, operations: properties, output: "info:/out", expected: Buffer.from("CMYK|cmyk  4.0|0") },
        { name: "unique colors control", input: transparent, operations: ["-unique-colors", ...count], output: "info:/out", expected: Buffer.from("4x1/4") },
        { name: "unchanged color count", input: transparent, operations: count, output: "info:/out", expected: Buffer.from("5x1/4") },
    ])(`$name (sync)`, async ({ input, operations, output, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = [...input, "-colorspace", "CMYK", ...operations, output];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes)).toEqual(expected);
    });
