import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, with and without explicit source clamping.

for (const clamp of [false, true])
it.each([
    ["spline", "2104745b47e67a602104745b47e6a48a"],
    ["catrom", "230b88184f0c75a4230b88184f0cb9ca"],
    ["average9", "42ed8d377d27676742ed8d377d279b9b"],
    ["average16", "3cfd93d3763681813cfd93d376368181"],
])(`sync: %s clamps above-white source indices (clamp=${clamp})`, async (method, expected) => {
    const files = new Map<string, Uint8Array>();

    const args = ["(", "xc:#173e5970", "xc:#b56829cf", "+append", "-channel", "RGB",
        "-evaluate", "add", "150%", "+channel", ...(clamp ? ["-clamp"] : []), ")",
        "(", "(", "xc:#7258b433", "xc:#2ba761cf", "+append", ")", ")",
        "-interpolate", method!, "-clut", "-depth", "16", "-endian", "MSB", "rgba:/out"];
    {
        expect(runMagickCliSync(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
