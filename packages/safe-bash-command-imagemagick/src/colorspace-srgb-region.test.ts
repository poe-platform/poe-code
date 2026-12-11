import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, with selection cleared before raw export.

for (const selectedPixels of [1, 513])
for (const selection of ["region", "write-mask", "none"] as const)
it.each([
    { space: "HSL", protectedPixel: "95af59" },
    { space: "Lab", protectedPixel: "5f8359" },
])(`sync: $space to sRGB with ${selection}, ${selectedPixels} selected pixels`, async ({ space, protectedPixel }) => {
    const input = Buffer.concat([Buffer.from(`P6\n${selectedPixels * 2} 1\n255\n`), Buffer.from("195693".repeat(selectedPixels) + "1c5996".repeat(selectedPixels), "hex")]);

    const files = new Map<string, Uint8Array>([["/in.ppm", input]]);
    const argv = [
        ...(selection === "write-mask" ? ["(", "-size", `${selectedPixels * 2}x1`, "xc:white", "-fill", "black", "-draw", `rectangle 0,0 ${selectedPixels - 1},0`, "-write", "mpr:mask", "+delete", ")"] : []),
        "/in.ppm", "-colorspace", space,
        ...(selection === "region" ? ["-region", `${selectedPixels}x1+0+0`] : selection === "write-mask" ? ["-write-mask", "mpr:mask"] : []),
        "-colorspace", "sRGB",
        ...(selection === "region" ? ["+region"] : selection === "write-mask" ? ["+write-mask"] : []),
        "-depth", "8", "rgb:-",
    ];

    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(output).toString("hex")).toBe("195693".repeat(selectedPixels) + (selection === "none" ? "1c5996" : protectedPixel).repeat(selectedPixels));
});
