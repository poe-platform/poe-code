import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI composites the four inks independently.

    it.each([
        ["#b5267382", "1x1", "00672f26ff"],
        ["#b52673", "1x1", "00c95d4aff"],
        ["#b5267382", "2x1", "00672f26ff00000000ff"],
        ["#b5267300", "1x1", "00000000ff"],
        ["#b5267382", "1x1+2+0", "00000000ff"],
    ])(`sync: extent composites CMYK %s over white at %s`, async (color, geometry, expected) => {
        const argv = [`xc:${color}`, "-colorspace", "CMYK", "-background", "white", "-extent", geometry, "-depth", "8", "cmyka:/out"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
