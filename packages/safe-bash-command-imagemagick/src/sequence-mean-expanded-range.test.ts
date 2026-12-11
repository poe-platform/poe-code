import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI raw RGBA8 reference pixels.

it.each([
    { name: "expanded first input", size: "2x1", pixels: 2, expected: "ff708080" },
    { name: "equal dimensions control", size: "1x1", pixels: 1, expected: "ff708080" },
    { name: "reversed inputs control", size: "2x1", pixels: 2, reverse: true, expected: "ff708080" },
    { name: "unscaled control", size: "2x1", pixels: 2, unscaled: true, expected: "d0605060" },
    { name: "expanded rows", size: "1x2", pixels: 2, expected: "ff708080" },
    { name: "working-plane chunk boundary", size: "514x1", firstSize: "513x1", pixels: 514, expected: "ff708080" },
])(`sync: preserves Mean operands during canvas expansion ($name)`, async ({ size, firstSize, pixels, reverse, unscaled, expected }) => {
    const inputs = [
        ["(", ...(firstSize ? ["-size", firstSize] : []), "xc:#e0206040", ...(unscaled ? [] : ["-evaluate", "multiply", "2"]), ")"],
        ["(", "-size", size, "xc:#c0a04080", ")"],
    ];
    if (reverse) inputs.reverse();
    const argv = [...inputs.flat(), "-evaluate-sequence", "Mean", "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(output.toString("hex")).toBe(expected.repeat(pixels));
});
