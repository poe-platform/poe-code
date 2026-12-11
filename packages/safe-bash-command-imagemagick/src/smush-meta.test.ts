import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference outputs from the reported reproduction.

for (const direction of ["+smush", "-smush"])
it.each([
    { name: "samples", tail: ["-channel", "Meta0", "-separate", "+channel", "-depth", "8", "gray:-"], expected: "80c0" },
    { name: "gap samples", gap: "1", tail: ["-channel", "Meta0", "-separate", "+channel", "-depth", "8", "gray:-"], expected: "8000c0" },
    { name: "overlapping samples", gap: "-1", tail: ["-channel", "Meta0", "-separate", "+channel", "-depth", "8", "gray:-"], expected: "b5" },
    { name: "editable channel", tail: ["-channel", "Meta0", "-evaluate", "Set", "50%", "-separate", "+channel", "-depth", "8", "gray:-"], expected: "8080" },
    { name: "visible RGBA", tail: ["-depth", "8", "rgba:-"], expected: "2020202060606060" },
    { name: "channel count", tail: ["-format", "%wx%h/%[channels]", "info:"], expected: Buffer.from(`${direction === "+smush" ? "2x1" : "1x2"}/srgba 5.1`).toString("hex") },
    { name: "single input samples", single: true, tail: ["-channel", "Meta0", "-separate", "+channel", "-depth", "8", "gray:-"], expected: "80" },
    { name: "single input channels", single: true, tail: ["-format", "%wx%h/%[channels]", "info:"], expected: Buffer.from("1x1/srgba 5.1").toString("hex") },
])(`sync ${direction}: $name`, async ({ tail, expected, single = false, gap = "0" }) => {
    const argv = [
        "-background", "none",
        "(", "xc:#202020", "-duplicate", "3", "xc:#808080", "-combine", ")",
        ...(single ? [] : ["(", "xc:#606060", "-duplicate", "3", "xc:#c0c0c0", "-combine", ")", direction, gap]),
        ...tail,
    ];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : typeof result.stdout === "string" ? Buffer.from(result.stdout) : new Uint8Array();
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
