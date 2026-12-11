import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, seed 123, two opaque RGB pixels.

it.each([
    [["-filter", "Point"], [], "ffffffffffff"],
    [["-filter", "Triangle"], [], "14283cffffff"],
    [["-filter", "Box"], [], "14283cffffff"],
    [["-filter", "Lanczos"], [], "132538ffffff"],
    [[], [], "132538ffffff"],
    [["-filter", "Point", "+filter"], [], "132538ffffff"],
    [["-filter", "Point"], ["+filter"], "ffffffffffff"],
    [["-filter", "Triangle"], ["-filter", "Point"], "14283cffffff"],
    [[], ["-filter", "Point"], "132538ffffff"],
] as const)(`sync: sketches with selected resize filter %j`, async (filter, after, expected) => {
    const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from("0a141e5a6e82", "hex")]);
    const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

    const args = ["-seed", "123", "/in.ppm", ...filter, "-sketch", "0x1+45",
        ...after, "-depth", "8", "rgb:-"];
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
