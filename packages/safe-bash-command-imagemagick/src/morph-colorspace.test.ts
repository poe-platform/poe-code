import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, including both unchanged endpoints.

it.each([
    { colorspace: "HSL", count: "1", expected: "d14590ff2d30b4ff238955ff" },
    { colorspace: "Lab", count: "1", expected: "d14590ff8e7473ff238955ff" },
    { colorspace: "XYZ", count: "1", expected: "d14590ff9b6e77ff238955ff" },
    { colorspace: "YUV", count: "1", expected: "d14590ff7a6773ff238955ff" },
    { colorspace: "Lab", count: "2", expected: "d14590ffa5687dff747c69ff238955ff" },
    { colorspace: "HSL", count: "0", expected: "d14590ff238955ff" },
    { colorspace: "sRGB", count: "1", expected: "d14590ff7a6773ff238955ff" }
])(`interpolates working $colorspace samples with $count morph frames (sync)`, async ({ colorspace, count, expected }) => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:#d14590", "xc:#238955", "-colorspace", colorspace, "-morph", count, "-colorspace", "sRGB", "+append", "-depth", "8", "rgba:/out"];

    const stderr = "";
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
