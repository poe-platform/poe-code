import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw big-endian gray16.

it.each([
    { geometry: "(3x1)", expected: "55ab8080ab55" },
    { geometry: "3x1", expected: "55ab8080ab55" },
    { geometry: "(1x1)", expected: "40408080c0c0" },
    { geometry: "1x1", expected: "40408080c0c0" },
])(`sync: reads parenthesized statistic geometry $geometry`, async ({ geometry, expected }) => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:#404040", "xc:#808080", "xc:#c0c0c0", "+append",
        "-statistic", "Mean", geometry, "-depth", "16", "-endian", "MSB", "gray:-"];
    const stdout: number[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    stderr = typeof result.stderr === "string" ? result.stderr : stderr;
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
