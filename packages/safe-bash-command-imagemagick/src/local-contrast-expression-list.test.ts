import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete RGB8 output, nine bytes per frame.

it.each([
    ["100x30", "49687de5bb92a692bb49687de5bb92a692bb"],
    ["100x60", "5a809affe6b3cdb3e65a809affe6b3cdb3e6"],
    ["100x%[fx:30*n]", "5a809affe6b3cdb3e65a809affe6b3cdb3e6"],
    ["100x%[fx:30*(t+1)]", "49687de5bb92a692bb5a809affe6b3cdb3e6"],
    ["100x%[fx:20*u[1].w]", "5a809affe6b3cdb3e65a809affe6b3cdb3e6"],
    ["100x%[fx:20*w]", "5a809affe6b3cdb3e65a809affe6b3cdb3e6"],
])(`sync: expands local-contrast list geometry %s`, async (geometry, expected) => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:#385060", "xc:#b09070", "xc:#807090", "+append",
        "-colorspace", "sRGB", "-virtual-pixel", "edge", "-duplicate", "1",
        "-local-contrast", geometry, "-depth", "8", "rgb:-"];
    const stdout: number[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
