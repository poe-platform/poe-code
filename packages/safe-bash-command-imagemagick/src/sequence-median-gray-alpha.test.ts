import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const depth of [8, 16])
it.each([
    { name: "gray alpha", colors: ["#404040c0", "#80808020"], space: "Gray", operation: "Median", expected: "404040c0" },
    { name: "reversed gray alpha", colors: ["#80808020", "#404040c0"], space: "Gray", operation: "Median", expected: "404040c0" },
    { name: "equal gray alpha", colors: ["#40404080", "#80808080"], space: "Gray", operation: "Median", expected: "80808080" },
    { name: "sRGB alpha", colors: ["#404040c0", "#80808020"], space: "sRGB", operation: "Median", expected: "80808020" },
    { name: "gray mean", colors: ["#404040c0", "#80808020"], space: "Gray", operation: "Mean", expected: "60606070" },
])(`sync, ${depth}-bit: matches native sequence $name`, async ({ colors, space, operation, expected }) => {
    // ImageMagick 7.1.2-35 Q16-HDRI ranks gray and alpha once each.
    const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);

    const argv = [...colors.map(color => `xc:${color}`), "-colorspace", space,
        "-evaluate-sequence", operation, "-colorspace", "sRGB", "-depth", String(depth), "-endian", "MSB", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("/out")!;
    const samples = Buffer.from(expected, "hex");
    expect(Buffer.from(output).toString("hex")).toBe(depth === 8 ? expected
        : Buffer.from([...samples].flatMap(sample => [sample, sample])).toString("hex"));
});
