import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8.
const cases = [
    { space: "HSL", edge: false, channel: undefined, hex: "405060ff506080ff203030ff" },
    { space: "HSL", edge: true, channel: undefined, hex: "000000ffffffffff000000ff" },
    { space: "HSL", edge: true, channel: "R", hex: "604050ff508068ff202030ff" },
    { space: "Lab", edge: false, channel: undefined, hex: "405060ff506080ff203030ff" },
    { space: "Lab", edge: true, channel: undefined, hex: "008098ff00ffffff00787cff" },
    { space: "Lab", edge: true, channel: "R", hex: "00131fffcedeffff001515ff" },
    { space: "sRGB", edge: true, channel: undefined, hex: "000000ffc0c0ffff000000ff" },
];

it.each(cases)(`sync: preserves $space edge=$edge channel=$channel through sRGB conversion`, async ({ space, edge, channel, hex }) => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["/out.raw", original]]);

    const args = ["xc:#405060", "xc:#506080", "xc:#203030", "+append", "-colorspace", space,
        ...(channel ? ["-channel", channel] : []), ...(edge ? ["-edge", "1"] : []),
        "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out.raw"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out.raw")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});
