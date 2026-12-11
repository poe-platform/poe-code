import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    { name: "Max", operation: ["-evaluate-sequence", "Max"], expected: "e080334b" },
    { name: "Median", operation: ["-evaluate-sequence", "Median"], expected: "e080164b" },
    { name: "Mean control", operation: ["-evaluate-sequence", "Mean"], expected: "79512548" },
    { name: "separation control", operation: ["-channel", "G", "-separate"], expected: "808080ff" },
])(`sync: preserves half saturation in $name`, async ({ operation, expected }) => {
    // ImageMagick 7.1.2-35 Q16-HDRI reference bytes.
    const inputs = operation[0] === "-evaluate-sequence"
        ? ["xc:#11223344", "(", "xc:#210b1b4b", "-colorspace", "HSL", ")"]
        : ["xc:#210b1b4b", "-colorspace", "HSL"];
    const argv = [...inputs, ...operation, "+channel", "-depth", "8", "rgba:-"];
    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(output.toString("hex")).toBe(expected);
});
