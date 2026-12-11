import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: polaroid drops the palette index channel.

    it.each([
        { type: "Palette", polaroid: true, expected: "DirectClass sRGB Alpha|srgba 4.0" },
        { type: "PaletteAlpha", polaroid: true, expected: "DirectClass sRGB Alpha|srgba 4.0" },
        { type: undefined, polaroid: true, expected: "DirectClass sRGB Alpha|srgba 4.0" },
        { type: "Palette", polaroid: false, expected: "PseudoClass sRGB |srgb  4.0" },
    ])(`sync: reports native storage class and channels (type=$type, polaroid=$polaroid)`, async ({ type, polaroid, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-seed", "7", "-size", "8x6", "xc:red", ...(type ? ["-type", type] : []),
            ...(polaroid ? ["-polaroid", "0"] : []), "-format", "%r|%[channels]", "info:/out"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr || (typeof result.stderr === "string" ? result.stderr : "")).toBe(0);
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
