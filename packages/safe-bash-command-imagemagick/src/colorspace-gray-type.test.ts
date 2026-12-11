import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reports Grayscale immediately after conversion,
// but recomputes GrayscaleAlpha after -unique-colors without dropping alpha.

for (const alpha of ["80", "ff"])
for (const unique of [false, true])
for (const output of ["info", "rgba"])
it(`sync: Gray conversion with alpha ${alpha}, unique=${unique}, ${output}`, async () => {
    const files = new Map<string, Uint8Array>();

    const args = [`xc:#123456${alpha}`, "-colorspace", "Gray", ...(unique ? ["-unique-colors"] : []),
        ...(output === "info" ? ["-format", "%[type]|%[channels]|%[opaque]", "info:out"] : ["-depth", "8", "rgba:out"])];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    const bytes = files.get("out")!;
    expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex")).toBe(output === "info"
        ? `${unique ? "GrayscaleAlpha" : "Grayscale"}|graya 2.0|${alpha === "ff" ? "True" : "False"}`
        : `2f2f2f${alpha}`);
});
