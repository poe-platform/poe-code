import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const depth of [8, 16])
it.each([
    { name: "GrayAlpha before sRGB", inputs: ["(", "xc:#4a4a4a82", "-colorspace", "Gray", ")", "xc:#297d3846"] },
    { name: "GrayAlpha after sRGB", inputs: ["xc:#297d3846", "(", "xc:#4a4a4a82", "-colorspace", "Gray", ")"] },
    { name: "sRGB control", inputs: ["xc:#4a4a4a82", "xc:#297d3846"] },
])(`sync, ${depth}-bit: ranks Median using output channels ($name)`, async ({ inputs }) => {
    // ImageMagick 7.1.2-35 Q16-HDRI counts gray in each output RGB channel.
    const argv = [...inputs, "-evaluate-sequence", "Median", "-depth", String(depth), "-endian", "MSB", "rgba:-"];
    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(result.stderr).toBe("");
    expect(output.toString("hex")).toBe(depth === 8 ? "4a4a4a82" : "4a4a4a4a4a4a8282");
});
