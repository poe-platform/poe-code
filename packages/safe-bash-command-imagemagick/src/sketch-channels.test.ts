import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, seed 123, two opaque RGB pixels.

it.each([
    [["-channel", "R"], "13141eff6e82"],
    [["-channel", "G"], "0a251e5aff82"],
    [["-channel", "B"], "0a14385a6eff"],
    [["-channel", "A"], "0a141e5a6e82"],
    [["-channel", "RGB"], "132538ffffff"],
    [[], "132538ffffff"],
    [["-channel", "R", "+channel"], "132538ffffff"],
] as const)(`sync: sketches selected channels %j`, async (selection, expected) => {
    const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from("0a141e5a6e82", "hex")]);
    const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

    const args = ["-seed", "123", "/in.ppm", ...selection, "-sketch", "0x1+45",
        "+channel", "-depth", "8", "rgb:-"];
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
