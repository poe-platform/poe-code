import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Dispose places working samples on the page canvas.
const cases = [
    { colorspace: "HSL", output: ["-colorspace", "sRGB", "-depth", "8", "rgba:-"], pixel: "33669980", background: "ffffff00" },
    { colorspace: "CMYK", output: ["-alpha", "off", "-channel", "K", "-separate", "+channel", "-depth", "8", "gray:-"], pixel: "66", background: "00" },
    { colorspace: "Gray", output: ["-colorspace", "sRGB", "-depth", "8", "rgba:-"], pixel: "5f5f5f80", background: "ffffff00" }
];

    for (const { page, pixels } of [
        { page: "3x1+1+0", pixels: [0, 1, 1] },
        { page: "3x2+1+1", pixels: [0, 0, 0, 0, 1, 1] },
        { page: "3x1-1+0", pixels: [1, 0, 0] },
        { page: "3x1+2+0", pixels: [0, 0, 1] }
    ]) it.each(cases)(`sync: aligns $colorspace samples with Dispose page ${page}`, async ({ colorspace, output, pixel, background }) => {
        const argv = ["(", "-size", "2x1", "xc:#33669980", "-colorspace", colorspace, "-repage", page, ")", "-layers", "Dispose", ...output];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(pixels.map(present => present ? pixel : background).join(""));
    });
