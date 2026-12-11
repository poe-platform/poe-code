import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI resets the reduction's image type;
// an active type setting is still applied at output without changing pixels.

for (const operation of [["-poly", "1,1"], ["-evaluate-sequence", "Mean"]])
it.each([
    { name: "expired type setting", input: ["-respect-parentheses", "(", "-type", "Grayscale", "xc:red", ")"], reduce: true, raw: false, expected: "Palette" },
    { name: "no reduction", input: ["-respect-parentheses", "(", "-type", "Grayscale", "xc:red", ")"], reduce: false, raw: false, expected: "Grayscale" },
    { name: "active type setting", input: ["-type", "Grayscale", "xc:red"], reduce: true, raw: false, expected: "Grayscale" },
    { name: "unchanged pixels", input: ["-respect-parentheses", "(", "-type", "Grayscale", "xc:red", ")"], reduce: true, raw: true, expected: "ff0000ff" },
])(`sync ${operation[0]}: $name`, async ({ input, reduce, raw, expected }) => {
    const argv = [...input, ...(reduce ? operation : []), ...(raw ? ["-depth", "8", "rgba:-"] : ["-format", "%[type]", "info:"])];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = raw ? Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []).toString("hex")
        : result.stdout;
    expect(output).toBe(expected);
});
