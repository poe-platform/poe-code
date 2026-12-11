import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// First four cases: ImageMagick 7.1.2-35 Q16-HDRI, including unchanged endpoints.
// Also cover chunk boundaries, Q16 precision and independent generated frames.

it.each([
    { count: "1", channel: "Meta0", expected: "406080" },
    { count: "2", channel: "Meta0", expected: "40556b80" },
    { count: "0", channel: "Meta0", expected: "4080" },
    { count: "1", channel: "R", expected: "000000" },
    { count: "2", channel: "Meta0", expected: "40".repeat(4100) + "55".repeat(4100) + "6b".repeat(4100) + "80".repeat(4100), size: "2050x2" },
    { count: "1", channel: "Meta0", expected: "123412351236", colors: ["123412341234", "123612361236"], depth: "16" },
    { count: "2", channel: "Meta0", expected: "406b5580", reverse: true },
])(`sync: morph $count frames, separate $channel`, async ({ count, channel, expected, size = "1x1", colors = ["404040", "808080"], depth = "8", reverse = false }) => {
    const argv = [
        "-size", size,
        "(", "xc:black", "-duplicate", "3", `xc:#${colors[0]}`, "-combine", ")",
        "(", "xc:black", "-duplicate", "3", `xc:#${colors[1]}`, "-combine", ")",
        "-morph", count, ...(reverse ? ["-swap", "1,2"] : []),
        "-channel", channel, "-separate", "+channel", "-depth", depth, "-endian", "MSB", "gray:-",
    ];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
