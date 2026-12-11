import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: coalesce copies channels into the first canvas.

for (const operation of [["-coalesce"], ["-layers", "coalesce"]])
for (const output of ["metadata", "pixels"])
it.each([
    { first: "Gray", second: "sRGB", pixels: "5f5f5fcccccc" },
    { first: "CMYK", second: "sRGB", pixels: "336699337fbf" },
    { first: "sRGB", second: "CMYK", pixels: "336699005faf" },
    { first: "Gray", second: "Gray", pixels: "5f5f5f8c8c8c" },
    { first: "sRGB", second: "sRGB", pixels: "336699cc8040" },
    { first: "CMYK", second: "CMYK", pixels: "336699cc8040" },
])(`sync ${operation.join(" ")} ${output}: $first/$second`, async ({ first, second, pixels }) => {
    const argv = ["(", "-size", "2x1", "xc:#336699", "-colorspace", first, ")",
        "(", "-size", "1x1", "xc:#cc8040", "-colorspace", second, "-repage", "2x1+1+0", ")", ...operation,
        ...(output === "metadata" ? ["-format", "%[colorspace];", "info:"] : ["-delete", "0", "-colorspace", "sRGB", "-depth", "8", "rgb:-"])];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(output === "metadata" ? result.stdout : Buffer.from(bytes).toString("hex"))
        .toBe(output === "metadata" ? `${first};${first};` : pixels);
});
