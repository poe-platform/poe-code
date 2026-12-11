import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete RGBA8 output from ImageMagick 7.1.2-35 Q16-HDRI.
for (const [space, blurred] of [
    ["Lab", "536d75ff6f827cff"],
    ["HSL", "4f7b7aff6c8a77ff"],
    ["sRGB", "526d74ff6e837cff"]
] as const)

it.each([
    ["100%", blurred],
    ["0", "406070ff809080ff"],
    [undefined, "406070ff809080ff"]
])(`preserves ${space} selective blur on conversion to sRGB (sync, threshold=%s)`, async (threshold, expected) => {
    const args = ["xc:#406070", "xc:#809080", "+append", "-colorspace", space,
        ...(threshold === undefined ? [] : ["-selective-blur", `1x1+${threshold}`]),
        "-colorspace", "sRGB", "-depth", "8", "rgba:-"];
    let output: Uint8Array;
    {
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        output = result.stdoutBytes ?? new Uint8Array();
    }
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
