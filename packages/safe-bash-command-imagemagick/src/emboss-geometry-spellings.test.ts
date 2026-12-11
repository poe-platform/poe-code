import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, LC_ALL=C, MAGICK_THREAD_LIMIT=1. Exact native RGBA bytes.

it.each(["1x2", "1,2", "1/2", "(1x2)"])(`sync: matches native emboss geometry %s`, async geometry => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:#305060", "xc:#507080", "xc:#908050", "+append",
        "-emboss", geometry, "-depth", "8", "rgba:-"];
    const stdout: number[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.from(output).toString("hex")).toBe("55ffffffff0000ff00aaffff");
});
