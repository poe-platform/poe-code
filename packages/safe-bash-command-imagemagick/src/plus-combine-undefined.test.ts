import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: Undefined selects sRGB for +combine.

for (const { input, operation, output, expected } of [
    { input: ["xc:#124578"], operation: ["+combine", "Undefined"], output: "rgba", expected: "3e4578ff" },
    { input: ["xc:#12457890"], operation: ["+combine", "uNdEfInEd"], output: "rgba", expected: "3e457890" },
    { input: ["xc:#12457890", "-colorspace", "Lab"], operation: ["+combine", "Undefined"], output: "info", expected: "sRGB" },
    { input: ["xc:#12457890", "-colorspace", "Lab"], operation: ["-combine"], output: "info", expected: "CIELab" },
])
it(`sync: ${input.join(" ")} ${operation.join(" ")} ${output}`, async () => {

    const files = new Map<string, Uint8Array>();
    const args = [...input, ...operation, ...(output === "info"
        ? ["-format", "%[colorspace]", "info:/out"] : ["-depth", "8", "rgba:/out"])];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    expect(result.exitCode, stderr).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex")).toBe(expected);
});
