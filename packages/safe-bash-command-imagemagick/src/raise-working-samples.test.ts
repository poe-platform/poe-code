import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes, including the unshaded controls.

for (const [scale, bevel, crop, expected] of [
    ["3", true, "1x1+3+2", [112, 64, 176, 128]],
    ["1", true, "1x1+3+2", [112, 64, 176, 128]],
    ["3", true, "1x1+0+0", [99, 74, 133, 108]],
    ["1", true, "1x1+0+0", [179, 154, 213, 188]],
    ["3", false, "1x1+3+2", [112, 64, 176, 128]]
] as const)
it(`preserves bevel working values: scale ${scale}, bevel ${bevel}, ${crop}, sync`, async () => {
    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const args = ["-size", "8x6", "xc:#7040b080", "-evaluate", "Multiply", scale,
        ...(bevel ? ["-raise", "2x1"] : []), "-evaluate", "Divide", scale,
        "-crop", crop, "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Array.from(output)).toEqual(expected);
});
