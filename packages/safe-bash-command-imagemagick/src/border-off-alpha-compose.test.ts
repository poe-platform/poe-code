import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI treats alpha Off as opaque during border composition.
// Xor uses straight color channels, normalized by the resulting alpha.

    it.each([
        { alpha: "Off", compose: "Copy", expected: "204020404080c0ff20402040" },
        { alpha: "Off", compose: "Multiply", expected: "20402040326896ff20402040" },
        { alpha: "Off", compose: "Xor", expected: "204020404080c0bf20402040" },
        { alpha: "Off", compose: "Over", expected: "204020404080c0ff20402040" },
        { alpha: "On", compose: "Copy", expected: "204020404080c08020402040" },
    ])(`sync: border $compose with alpha $alpha`, async ({ alpha, compose, expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#4080c080", "-alpha", alpha, "-colorspace", "sRGB", "-bordercolor", "#20402040",
            "-compose", compose, "-border", "1x0", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
