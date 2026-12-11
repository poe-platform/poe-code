import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI copies fractional Lab samples into mixed sRGB output.

for (const direction of ["+append", "-append"])
it.each([
    { name: "mixed pixel", inputs: ["xc:red"], output: ["-format", "%[pixel:p{0,0}]", "info:/out"], expected: "srgba(21.0427%,50.4151%,40.547%,0.501961)", text: true },
    { name: "mixed inks", inputs: ["xc:red"], output: ["-depth", "16", "-endian", "MSB", "cmyka:/out"], expected: "95250000321c7eef80800000ffffffff0000ffff", text: false },
    { name: "relabeled control", inputs: ["-set", "colorspace", "sRGB", "xc:red"], output: ["-format", "%[pixel:p{0,0}]", "info:/out"], expected: "srgba(21.0427%,50.4151%,40.547%,0.501961)", text: true },
    { name: "Lab control", inputs: ["+clone"], output: ["-format", "%[pixel:p{0,0}]", "info:/out"], expected: "cielaba(21.0427,1.05838,-24.1051,0.501961)", text: true },
])(`sync ${direction}: $name`, async ({ inputs, output, expected, text }) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#12345680", "-colorspace", "Lab", ...inputs, direction, ...output];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(text ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(expected);
});
