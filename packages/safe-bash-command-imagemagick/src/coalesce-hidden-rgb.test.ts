import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const alphaOff of [false, true])
for (const operation of [["-coalesce"], ["-layers", "coalesce"]])
it.each([
    { name: "Background disposal", input: ["(", "-dispose", "Background", "-size", "2x1", "xc:red", ")", "(", "-dispose", "None", "-size", "1x1", "xc:blue", "-repage", "2x1+1+0", ")"], expected: "ff0000ff0000ffff", alphaExpected: "ff0000000000ffff" },
    { name: "None disposal", input: ["(", "-dispose", "None", "-size", "2x1", "xc:red", ")", "(", "-dispose", "None", "-size", "1x1", "xc:blue", "-repage", "2x1+1+0", ")"], expected: "ff0000ff0000ffff", alphaExpected: "ff0000ff0000ffff" },
    { name: "Previous disposal", input: ["(", "-dispose", "Previous", "-size", "2x1", "xc:red", ")", "(", "-dispose", "None", "-size", "1x1", "xc:blue", "-repage", "2x1+1+0", ")"], expected: "ffffffff0000ffff", alphaExpected: "ffffffff0000ffff" },
    { name: "default background", input: ["xc:none"], expected: "000000ff" },
    { name: "red background", input: ["-background", "red", "xc:none"], expected: "000000ff" },
    { name: "black background", input: ["-background", "black", "xc:none"], expected: "000000ff" },
    { name: "colored transparent pixel", input: ["xc:#12345600"], expected: "123456ff" },
    { name: "offset on a red canvas", input: ["-background", "red", "xc:#12345600", "-repage", "3x1+1+0"], expected: "ff0000ff123456ffff0000ff" },
    { name: "transparent second frame over opaque first", input: ["xc:blue", "xc:#12345600"], expected: "0000ffff0000ffff" },
])(`sync ${operation.join(" ")} alphaOff=${alphaOff} preserves hidden RGB: $name`, async ({ input, expected, alphaExpected }) => {
    const argv = ["-size", "1x1", ...input, ...operation, ...(alphaExpected ? ["-delete", "0"] : []), ...(alphaOff || !alphaExpected ? ["-alpha", "off"] : []), "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(bytes).toString("hex")).toBe(!alphaOff && alphaExpected ? alphaExpected : expected);
});
