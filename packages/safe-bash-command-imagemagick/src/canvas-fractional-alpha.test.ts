import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: retain alpha until output quantization.

for (const prefix of ["xc", "canvas"])
for (const output of ["16", "8", "text"])
it.each([
    ["0", "0000", "00", "0"],
    ["0.25", "4000", "40", "0.25"],
    ["0.5", "8000", "80", "0.5"],
    ["25%", "4000", "40", "0.25"],
    ["50%", "8000", "80", "0.5"],
    ["1", "ffff", "ff", "1"],
])(`sync: ${prefix} preserves alpha %s in ${output} output`, async (alpha, word, byte, text) => {
    const files = new Map<string, Uint8Array>();

    const args = [`${prefix}:rgba(10,30,70,${alpha})`, ...(output === "text"
        ? ["-format", "%[pixel:u]", "info:"]
        : ["-depth", output, "-endian", "MSB", "rgba:raw"])];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    if (output === "text") expect(result.stdout).toBe(`srgba(10,30,70,${text})`);
    else {
        const bytes = files.get("raw")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(output === "16" ? `0a0a1e1e4646${word}` : `0a1e46${byte}`);
    }
});
