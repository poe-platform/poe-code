import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    ["Gray", "R", "-raise", "a4a4a480a4a4a480a4a4a480"],
    ["Gray", "G", "-raise", "525252805252528052525280"],
    ["sRGB", "R", "-raise", "b340b080b340b080b340b080"],
    ["Gray", "R", "+raise", "2c2c2c802c2c2c802c2c2c80"],
    ["Gray", "G", "+raise", "525252805252528052525280"],
])(`matches native %s channel %s %s shading, sync`, async (space, channel, option, expected) => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["out", original]]);

    const argv = ["-size", "8x6", "xc:#7040b080", "-colorspace", space, "-channel", channel,
        option, "2x1", "+channel", "-colorspace", "sRGB", "-crop", "3x1+1+0", "-depth", "8", "rgba:out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode, String(result.stderr)).toBe(0);
    const output = files.get("out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI samples, including unchanged alpha.
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
