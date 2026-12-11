import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes, including untouched round trips.
const cases = [
    ["HSL", false, "4080a080"],
    ["HSL", true, "9979e680"],
    ["Lab", false, "4080a080"],
    ["Lab", true, "ee836480"],
    ["sRGB", true, "a0b0b880"],
] as const;

it.each(cases)(`sync: preserves %s blue-shift=%s through conversion to sRGB`, async (space, shift, expected) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["xc:#4080a080", "-colorspace", space,
        ...(shift ? ["-blue-shift", "1.5"] : []),
        "-colorspace", "sRGB", "-depth", "8", "rgba:/out.rgba"];

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
    const output = files.get("/out.rgba")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
