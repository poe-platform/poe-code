import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, including the cube before lookup.

it.each([
    { interpolation: "bilinear", depth: "16", expected: "41418787c9c97333" },
    { interpolation: "bilinear", depth: "8", expected: "4187c973" },
    { interpolation: "catrom", depth: "16", expected: "1b8c3d535ace7333" },
    { interpolation: "catrom", depth: "8", expected: "1b3d5a73" },
    { interpolation: undefined, depth: "16", expected: "0000000000007333" },
])(`sync: preserves fractional cube alpha, $interpolation, depth=$depth`, async ({ interpolation, depth, expected }) => {
    const files = new Map<string, Uint8Array>();

    const cube = ["hald:2", "-alpha", "set", "-channel", "A", "-evaluate", "set", "45%", "+channel"];
    const args = [
        ...(interpolation ? ["xc:#4187c9a0", "(", ...cube, ")", "-interpolate", interpolation, "-hald-clut"]
            : [...cube, "-crop", "1x1+0+0", "+repage"]),
        "-depth", depth, "-endian", "MSB", `rgba:${"/out"}`,
    ];
    let output: Uint8Array;
    {
        expect(runMagickCliSync(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        output = files.get("/out")!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
