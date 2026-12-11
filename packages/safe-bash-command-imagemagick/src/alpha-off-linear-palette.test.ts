import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves linear RGB samples when disabling alpha.

it.each([
    { name: "Palette alpha off", options: ["-type", "Palette", "-alpha", "off"], expected: "b03050ff" },
    { name: "PaletteAlpha alpha off", options: ["-type", "PaletteAlpha", "-alpha", "off"], expected: "b03050ff" },
    { name: "PaletteAlpha retains alpha", options: ["-type", "PaletteAlpha"], expected: "b0305070" },
    { name: "direct alpha off", options: ["-alpha", "off"], expected: "b03050ff" },
    { name: "direct alpha off at 16-bit depth", color: "#2878a080", depth: "16", options: ["-alpha", "off"], expected: "28287878a0a0ffff" },
    { name: "direct alpha opaque at 16-bit depth", color: "#2878a080", depth: "16", options: ["-alpha", "opaque"], expected: "28287878a0a0ffff" },
    { name: "direct retains alpha at 16-bit depth", color: "#2878a080", depth: "16", options: [], expected: "28287878a0a08080" },
])(`sync: $name`, async ({ options, expected, color = "#b0305070", depth = "8" }) => {
    const argv = [`xc:${color}`, "-colorspace", "RGB", ...options, "-colorspace", "sRGB", "-depth", depth, "-endian", "MSB", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes) : Buffer.alloc(0);
    expect(output.toString("hex")).toBe(expected);
});
