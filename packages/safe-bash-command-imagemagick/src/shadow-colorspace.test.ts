import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, RGBA8 pixels after conversion back to sRGB.
const cases = [
    { space: "Lab", shadow: true, pixel: "00ffff66" },
    { space: "HSL", shadow: true, pixel: "26182866" },
    { space: "Lab", shadow: false, pixel: "5080c080" },
    { space: "HSL", shadow: false, pixel: "5080c080" },
    { space: "sRGB", shadow: true, pixel: "d0402066" },
];

    it.each(cases)(`preserves native $space pixels after shadow=$shadow (sync)`, async ({ space, shadow, pixel }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["-size", "3x2", "xc:#5080c080", "-colorspace", space, "-background", "#d04020",
            ...(shadow ? ["-shadow", "80x0+0+0"] : []), "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, String(result.stderr)).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixel.repeat(6));
    });
