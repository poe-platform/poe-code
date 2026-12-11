import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes, big-endian gray samples.
const samples = ["(", "-size", "1x1", "xc:#404040", "xc:#808080", "xc:#c0c0c0", "+append", ")"];

    it.each([
        { name: "Meta0", selection: ["-channel", "Meta0"], extra: false, output: "Meta0", expected: "202040406060" },
        { name: "default channels", selection: [], extra: false, output: "Meta0", expected: "202040406060" },
        { name: "explicit Default", selection: ["-channel", "Default"], extra: false, output: "Meta0", expected: "202040406060" },
        { name: "reset channels", selection: ["-channel", "R", "+channel"], extra: false, output: "Meta0", expected: "202040406060" },
        { name: "Meta1", selection: ["-channel", "Meta1"], extra: true, output: "Meta1", expected: "505050505050" },
        { name: "red selection preserves Meta0", selection: ["-channel", "R"], extra: false, output: "Meta0", expected: "40408080c0c0" },
        { name: "Meta1 selection preserves Meta0", selection: ["-channel", "Meta1"], extra: true, output: "Meta0", expected: "40408080c0c0" },
        { name: "Meta0 selection preserves Meta1", selection: ["-channel", "Meta0"], extra: true, output: "Meta1", expected: "a0a0a0a0a0a0" },
        { name: "grayscale control", selection: [], extra: false, output: "", expected: "202040406060" },
    ])(`sync: Polynomial respects $name`, async ({ selection, extra, output, expected }) => {
        const argv = [...(output ? ["-size", "3x1", "xc:#505050", "-duplicate", "3"] : []), ...samples,
            ...(extra ? ["-size", "3x1", "xc:#a0a0a0"] : []), ...(output ? ["-combine"] : []),
            ...selection, "-function", "Polynomial", "0.5,0", "+channel",
            ...(output ? ["-channel", output, "-separate", "+channel"] : []),
            "-depth", "16", "-endian", "MSB", "gray:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
