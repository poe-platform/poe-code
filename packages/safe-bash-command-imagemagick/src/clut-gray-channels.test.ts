import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: only two Gray inputs retain one color channel.

for (const sourceGray of [false, true])
for (const lookupGray of [false, true])
it.each([
    { operation: [], gray: "555555ff", rgb: "555555ff" },
    { operation: ["-channel", "R", "-negate", "+channel"], gray: "aaaaaaff", rgb: "aa5555ff" },
    { operation: ["-channel", "B", "-evaluate", "set", "100%", "+channel"], gray: "555555ff", rgb: "5555ffff" },
    { operation: ["-format", "%[colorspace]:%[channels]"], gray: "Gray:gray  1.0", rgb: "sRGB:srgb  3.0" },
])(`sync: sourceGray=${sourceGray}, lookupGray=${lookupGray}, $operation`, async ({ operation, gray, rgb }) => {
    const info = operation[0] === "-format";
    const argv = ["xc:#777777", ...(sourceGray ? ["-colorspace", "Gray"] : []),
        "(", "xc:#555555", ...(lookupGray ? ["-colorspace", "Gray"] : []), ")", "-clut", ...operation,
        ...(info ? ["info:"] : ["-depth", "8", `rgba:${"/out"}`])];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = info && true ? result.stdout
        : Buffer.from(files.get("/out")!).toString("hex");
    expect(output).toBe(sourceGray && lookupGray ? gray : rgb);
});
