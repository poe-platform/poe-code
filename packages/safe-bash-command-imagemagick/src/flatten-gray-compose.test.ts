import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: Gray canvases retain only the red/gray channel.

for (const operation of [["-flatten"], ["-layers", "flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "mosaic"]])
for (const depth of [8, 16])
it.each([
    { compose: "Copy", space: "sRGB", hex: "e8e8e840", hex16: "e8e8e8e8e8e84040" },
    { compose: "Multiply", space: "sRGB", hex: "535353a0", hex16: "538853885388a080" },
    { compose: "Over", space: "sRGB", hex: "797979a0", hex16: "79aa79aa79aaa080" },
    { compose: "Copy", space: "Gray", hex: "87878740", hex16: "87b687b687b64040" }
])(`sync ${operation.join(" ")} $compose from $space onto Gray at depth ${depth}`, async ({ compose, space, hex, hex16 }) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["(", "xc:#12345680", "-colorspace", "Gray", "-repage", "3x1+0+0", ")",
        "(", "xc:#e8742840", "-colorspace", space, "-repage", "3x1+0+0", ")",
        "-background", "none", "-compose", compose, ...operation,
        "-format", "%[colorspace]", "-write", "info:/info", "-colorspace", "sRGB", "-depth", String(depth), "-endian", "MSB", "rgba:/out"];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    const info = files.get("/info")!;
    expect(new TextDecoder().decode(info)).toBe("Gray");
    const padding = operation.includes("merge") ? "" : "0".repeat(depth === 16 ? 32 : 16);
    expect(Buffer.from(bytes).toString("hex")).toBe((depth === 16 ? hex16 : hex) + padding);
});
