import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    // Native ImageMagick 7.1.2 Q16-HDRI results, including identity splice.
    it.each([
        { background: "red", splice: "1x0+1+0", expected: "PaletteAlpha DirectClass sRGB Alpha" },
        { background: "#808080", splice: "1x0+1+0", expected: "GrayscaleAlpha DirectClass Gray Alpha" },
        { background: "red", splice: "0x0", expected: "GrayscaleAlpha DirectClass sRGB Alpha" },
        { background: "#808080", splice: "0x0", expected: "GrayscaleAlpha DirectClass Gray Alpha" },
        { background: "red", expected: "Grayscale DirectClass Gray Alpha" },
        { background: "red", splice: "1x0+1+0", pixels: true, expected: "2f2f2f80ff0000ff" },
        { background: "#808080", splice: "1x0+1+0", pixels: true, expected: "2f2f2f80808080ff" },
    ])(`recomputes splice image type with active alpha (sync): %j`, async ({ background, splice, pixels, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:#12345680", "-colorspace", "Gray", "-background", background,
            ...(splice ? ["-splice", splice] : []),
            ...(pixels ? ["-depth", "8", "rgba:out"] : ["-format", "%[type] %r", "info:out"])];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(pixels ? Buffer.from(bytes).toString("hex") : new TextDecoder().decode(bytes)).toBe(expected);
    });
