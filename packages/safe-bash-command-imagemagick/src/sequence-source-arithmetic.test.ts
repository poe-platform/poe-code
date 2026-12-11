import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-31 Q16-HDRI reference bytes.

for (const [operation, groupedHex, alphaHex, unrestrictedHex] of [
    ["Sum", "80000000", "000000e0", "a0c0e0e0"],
    ["Subtract", "80000000", "000000a0", "0040a0a0"],
    ["Multiply", "00000000", "00000018", "10201818"],
    ["Divide", "80000000", "00000000", "00000000"],
    ["Xor", "80000000", "000000e0", "a0c0e0e0"],
    ["Mean", "40000000", "00000070", "50607070"],
])
for (const png of [false, true])
it.each([
    { name: "separate selections", selections: ["R", "B"], expected: groupedHex },
    { name: "alpha selections", selections: ["A", "A"], expected: alphaHex },
    { name: "unrestricted control", selections: [], expected: unrestrictedHex },
    ...(operation === "Multiply" ? [{ name: "retained multiplication precision", selections: ["R", "B"], expected: "80000000", amplify: true }] : []),
])(`sync: ${operation} honors $name (png=${png})`, async ({ selections, expected, ...options }) => {
    const inputs = ["#80402020", "#2080c0c0"].flatMap((color, index) =>
        ["(", `xc:${color}`, ...(selections[index] ? ["-channel", selections[index]!] : []), ")"]);
    const argv = ["-respect-parentheses", ...inputs, "-evaluate-sequence", operation!, ...("amplify" in options ? ["-evaluate", "Multiply", "65535"] : []), "-depth", "8", png ? "PNG32:-" : "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(png ? decodeImage(bytes).data : bytes).toString("hex")).toBe(expected);
});
