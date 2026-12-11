import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete RGBA8 reference pixels from ImageMagick 7.1.2-35 Q16-HDRI.

for (const reverse of [false, true])
it.each([
    { colorspace: "Gray", expected: "63a28a23" },
    { colorspace: "sRGB", expected: "63a26e23" },
])(`sync: Mean combines $colorspace alpha with CMYK (reverse=${reverse})`, async ({ colorspace, expected }) => {
    const inputs = [
        ["(", "xc:#4a4a4a82", "-colorspace", colorspace, ")"],
        ["(", "xc:#297d3846", "-colorspace", "CMYK", ")"],
    ];
    if (reverse) inputs.reverse();
    const argv = [...inputs.flat(), "-evaluate-sequence", "Mean", "-colorspace", "sRGB", "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(result.stderr).toBe("");
    expect(output.toString("hex")).toBe(expected);
});
