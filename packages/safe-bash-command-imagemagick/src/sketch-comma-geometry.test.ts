import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, LC_ALL=C, MAGICK_THREAD_LIMIT=1, seed 42.

it.each([
    ["1,1,30", "4a93ddffffff70ff"],
    ["1x1+30", "4a93ddffffff70ff"],
    ["0x1", "4a95dfffffff77ff"],
] as const)(`sync: matches native sketch geometry %s`, async (geometry, expected) => {
    const files = new Map<string, Uint8Array>();

    const args = ["-seed", "42", "xc:#204060", "xc:#b06020", "+append",
        "-sketch", geometry, "-depth", "8", "rgba:-"];
    const stdout: number[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
