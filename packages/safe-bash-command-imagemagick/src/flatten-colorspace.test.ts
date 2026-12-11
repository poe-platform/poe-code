import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI; backgrounds blend in the working colorspace.
const spaces = [
    { space: "CMYK", gamma: "0.454545", hex: "89b0d7ff" },
    { space: "HSL", gamma: "0.454545", hex: "d37ff0ff" },
    { space: "RGB", gamma: "1", hex: "bec8dcff" },
    { space: "sRGB", gamma: "0.454545", hex: "97b7d7ff" }
];

for (const operation of [["-flatten"], ["-layers", "flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "mosaic"], []])
for (const output of ["info", "rgba"] as const)
it.each(spaces)(`sync ${operation.join(" ") || "round trip"} ${output}: $space`, async ({ space, gamma, hex }) => {
    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const argv = ["xc:#3070b080", "-colorspace", space, ...operation,
        ...(output === "info" ? ["-format", "%[colorspace] %x %y %U %[gamma] <%l> <%[custom:key]>", "info:/out"]
            : ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"])];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex"))
        .toBe(output === "info" ? `${space} 72 72 Undefined ${gamma} <> <>` : operation.length ? hex : "3070b080");
});

for (const operation of [["-flatten"], ["-layers", "flatten"], ["-mosaic"], ["-layers", "mosaic"]])
for (const output of ["info", "rgba"] as const)
it.each([
    { background: "red", hex: "ff0000ff7f7f7fff", metadata: "sRGB srgba 4.0" },
    { background: "white", hex: "ffffffff7f7f7fff", metadata: "Gray graya 2.0" }
])(`sync ${operation.join(" ")} grayscale layer with $background padding, ${output}`, async ({ background, hex, metadata }) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["xc:gray50", "-colorspace", "Gray", "-repage", "2x1+1+0", "-background", background, ...operation,
        ...(output === "info" ? ["-format", "%[colorspace] %[channels]", "info:/out"] : ["-depth", "8", "rgba:/out"])];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex")).toBe(output === "info" ? metadata : hex);
});
