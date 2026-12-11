import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick retains Palette's inactive alpha when Off is applied again.

it.each([
    { name: "Palette Off then Activate", type: "Palette", operations: ["-alpha", "off", "-alpha", "activate"], expected: "b0305070" },
    { name: "Palette Off then splice", type: "Palette", operations: ["-alpha", "off", "-background", "#8040a080", "-splice", "1x0+1+0"], expected: "b03050708040a080" },
    { name: "Palette Activate", type: "Palette", operations: ["-alpha", "activate"], expected: "b0305070" },
    { name: "PaletteAlpha Off then Activate", type: "PaletteAlpha", operations: ["-alpha", "off", "-alpha", "activate"], expected: "b0305000" },
])(`sync: $name`, async ({ type, operations, expected }) => {
    const argv = ["xc:#b0305070", "-colorspace", "sRGB", "-type", type, ...operations, "-colorspace", "sRGB", "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes) : Buffer.alloc(0);
    expect(output.toString("hex")).toBe(expected);
});
