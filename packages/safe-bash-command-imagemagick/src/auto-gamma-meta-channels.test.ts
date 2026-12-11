import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete big-endian 16-bit gray output.
for (const height of [1, 257])

    it.each([
        { name: "shared red correction", options: ["-auto-gamma", "+channel"], output: "R", constant: false, expected: "755575557555" },
        { name: "shared Meta0 correction", options: ["-auto-gamma", "+channel"], output: "Meta0", constant: false, expected: "7555ad81c4ca" },
        { name: "explicit default channels", options: ["-channel", "Default", "-auto-gamma", "+channel"], output: "Meta0", constant: false, expected: "7555ad81c4ca" },
        { name: "reset default channels", options: ["-channel", "Meta0", "+channel", "-auto-gamma"], output: "R", constant: false, expected: "755575557555" },
        { name: "explicit Meta0 preserves red", options: ["-channel", "Meta0", "-auto-gamma", "+channel"], output: "R", constant: false, expected: "404040404040" },
        { name: "explicit Meta0 preserves Meta0", options: ["-channel", "Meta0", "-auto-gamma", "+channel"], output: "Meta0", constant: false, expected: "40408080a0a0" },
        { name: "channel reset preserves Meta0", options: ["-channel", "Meta0", "+channel"], output: "Meta0", constant: false, expected: "40408080a0a0" },
        { name: "constant fifth plane", options: ["-auto-gamma"], output: "R", constant: true, expected: "800080008000" },
    ])(`sync: auto-gamma: $name (height=${height})`, async ({ options, output, constant, expected }) => {
        const argv = ["-size", `3x${height}`, "xc:#404040", "-duplicate", "3",
            ...(constant ? ["xc:#404040"] : ["(", "-size", `1x${height}`, "xc:#404040", "xc:#808080", "xc:#a0a0a0", "+append", ")"]),
            "-combine", ...options, "-channel", output, "-separate", "+channel", "-depth", "16", "-endian", "MSB",
            "gray:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(expected.repeat(height));
    });
