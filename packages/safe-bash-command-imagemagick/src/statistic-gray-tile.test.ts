import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8.

it.each([
    { virtualPixel: "horizontal-tile", background: "#27b49360", expected: "85858580" },
    { virtualPixel: "vertical-tile", background: "#27b49360", expected: "85858580" },
    { virtualPixel: "checker-tile", background: "#27b49360", expected: "7c7c7c95" },
    { virtualPixel: "edge", background: "#27b49360", expected: "6a6a6ac0" },
    { virtualPixel: "background", background: "#27b49360", expected: "2eac8e6b" },
    { virtualPixel: "horizontal-tile", background: "#93939360", expected: "85858580" },
])(`sync: Gray Mean with $virtualPixel and $background`, async ({ virtualPixel, background, expected }) => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:#a06030c0", "-colorspace", "Gray", "-background", background,
        "-virtual-pixel", virtualPixel, "-statistic", "Mean", "3x3", "-colorspace", "sRGB", "-depth", "8", "rgba:-"];
    const stdout: number[] = [];
    const stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, stderr).toBe(0);
    expect(result.stderr).toBe("");
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
