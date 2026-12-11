import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, cropped top-left RGBA pixels.

for (const [option, geometries, expected] of [
    ["-raise", ["2x", "2X", "2x0"], "9471c4a09471c4a09471c4a09471c4a0"],
    ["-raise", ["x1", "X1", "0x1"], "b39ad5bcb39ad5bc7040b0807040b080"],
    ["+raise", ["x1", "X1", "0x1"], "3b225d443b225d447040b0807040b080"],
] as const)
it.each(geometries)(`matches native ${option} %s with an omitted or zero bevel axis, sync`, async geometry => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["out", original]]);

    const args = ["-size", "8x6", "xc:#7040b080", "-set", "option:band", "2x1", option, geometry,
        "-crop", "2x2+0+0", "-depth", "8", "rgba:out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode, String(result.stderr)).toBe(0);
    const output = files.get("out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
