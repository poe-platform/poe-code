import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    ["Lab", "R", "23325180"],
    ["HSL", "R", "32516080"],
    ["DisplayP3", "R", "1b406080"],
    ["sRGB", "R", "22406080"],
    ...["Lab", "HSL", "DisplayP3", "sRGB"].map(space => [space, "A", "32406070"]),
])(`retains %s channel %s despeckle edits (sync)`, async (space, channel, expected) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#32406080", "-colorspace", space!, "-channel", channel!, "-despeckle", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, including selected working channels and alpha.
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
