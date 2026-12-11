import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves the color spelling's colorspace.

for (const prefix of ["xc", "canvas"])
it.each([
    ["gray", "Gray|gray  1.0"],
    ["grey", "Gray|gray  1.0"],
    ["GrAy", "Gray|gray  1.0"],
    ["GrEy", "Gray|gray  1.0"],
    ["gray40", "Gray|gray  1.0"],
    ["grey40", "Gray|gray  1.0"],
    ["gray(40%)", "Gray|gray  1.0"],
    ["graya(40%,0.5)", "Gray|graya 2.0"],
    ["#666666", "sRGB|srgb  3.0"],
    ["#7e7e7e", "sRGB|srgb  3.0"],
    ["black", "sRGB|srgb  3.0"],
    ["red", "sRGB|srgb  3.0"],
])(`sync: ${prefix}:%s retains its native colorspace and channels`, async (color, expected) => {
    const files = new Map<string, Uint8Array>([["out", Buffer.from("KEEP")]]);

    const args = [`${prefix}:${color}`, "-format", "%[colorspace]|%[channels]", "info:out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    const output = files.get("out")!;
    expect(new TextDecoder().decode(output)).toBe(expected);
});

for (const prefix of ["xc", "canvas"])
it.each([
    ["gray", "7e7e7eff"],
    ["grey", "bebebeff"],
    ["gray40", "666666ff"],
    ["#7e7e7e", "7e7e7eff7e7e7eff7e7e7eff"],
])(`sync: ${prefix}:%s separates its native color planes`, async (color, expected) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["-size", "1x1", `${prefix}:${color}`, "-separate", "-depth", "8", "rgba:-"];
    const chunks: Uint8Array[] = [];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
