import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI adopts the Gray Hald cube's channels.

it.each([
    ...["sRGB", "Gray", "CMYK", "Lab", "DisplayP3", "RGB"].map(source => ({
        source, cube: "Gray", output: ["-format", "%[colorspace]:%[channels]", "info:/out"], expected: "Gray:graya 2.0",
    })),
    { source: "sRGB", cube: "Gray", output: [], expected: "343434ff" },
    { source: "sRGB", cube: "Gray", output: ["-channel", "R", "-negate", "+channel"], expected: "cbcbcbff" },
    { source: "sRGB", cube: "Gray", output: ["-channel", "A", "-evaluate", "set", "50%", "+channel"], expected: "34343480" },
    { source: "sRGB", cube: "sRGB", output: ["-format", "%[colorspace]:%[channels]", "info:/out"], expected: "sRGB:srgba 4.0" },
    { source: "sRGB", cube: "sRGB", output: ["-channel", "R", "-negate", "+channel"], expected: "cba05cff" },
])(`sync: $source through $cube Hald: $output`, async ({ source, cube, output, expected }) => {
    const files = new Map<string, Uint8Array>();

    const info = output[0] === "-format";
    const args = ["xc:#34a05c", "-colorspace", source, "(", "hald:2", "-colorspace", cube, ")", "-hald-clut",
        ...output, ...(info ? [] : ["-depth", "8", "rgba:/out"])];
    {
        expect(runMagickCliSync(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString(info ? "utf8" : "hex")).toBe(expected);
});
