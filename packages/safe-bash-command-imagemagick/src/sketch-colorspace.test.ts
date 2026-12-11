import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, LC_ALL=C, MAGICK_THREAD_LIMIT=1, seed 123.

it.each([
    ["HSL", true, "rgb", "480202ffffff"],
    ["Lab", true, "rgb", "a10018ff5a00"],
    ["CMYK", true, "cmyk", "ff9f00fffff100ff"],
    ["CMYK", false, "cmyk", "aa5500e14e27007d"],
    ["sRGB", true, "rgb", "132538ffffff"],
] as const)(`sync: sketches %s working samples (sketch=%s)`, async (space, sketch, format, expected) => {
    const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from("0a141e5a6e82", "hex")]);
    const files = new Map([["in.ppm", input]]);

    const args = ["-seed", "123", "in.ppm", "-colorspace", space,
        ...(sketch ? ["-sketch", "0x1+45"] : []), "-depth", "8", `${format}:-`];
    const stdout: number[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
