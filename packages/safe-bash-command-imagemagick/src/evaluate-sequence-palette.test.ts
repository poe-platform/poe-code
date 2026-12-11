import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference metadata and raw RGBA pixels.

it.each([
    { type: "Palette", operator: ["-evaluate-sequence", "Mean"], output: "info", expected: "DirectClass sRGB |srgb  3.0" },
    { type: "PaletteAlpha", operator: ["-evaluate-sequence", "Median"], output: "info", expected: "DirectClass sRGB Alpha|srgba 4.0" },
    { type: "TrueColor", operator: ["-evaluate-sequence", "Mean"], output: "info", expected: "DirectClass sRGB |srgb  3.0" },
    { type: "Palette", operator: ["-evaluate-sequence", "Mean"], output: "pixels", expected: "6f5256ff6a8b9cff" },
    { type: "Palette", operator: ["-evaluate-sequence", "Mean"], output: "cycle", expected: "6a8b9cff6f5256ff" },
    { type: "TrueColor", operator: ["-evaluate-sequence", "Mean"], output: "cycle", expected: "6a8b9cff6f5256ff" },
    { type: "Palette", operator: ["-average"], output: "cycle", expected: "6a8b9cff6f5256ff" }
])(`sync: $operator $type $output`, async ({ type, operator, output, expected }) => {
    const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);

    const inputs = output === "info" ? ["xc:#b5267382", "xc:#297d3846"] : [
        "(", "xc:#b5267382", "xc:#297d3846", "+append", ")",
        "(", "xc:#297d3846", "xc:#aa99ff", "+append", ")"
    ];
    const argv = [...inputs, "-type", type, ...operator, ...(output === "info"
        ? ["-format", "%r|%[channels]", "info:/out"]
        : [...(output === "cycle" ? ["-cycle", "1"] : []), "-depth", "8", "rgba:/out"])];
    const stderr = "";

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
    const actual = files.get("/out")!;
    expect(Buffer.from(actual).toString(output === "info" ? "utf8" : "hex")).toBe(expected);
});
