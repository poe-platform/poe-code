import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes, big-endian gray samples.
const samples = ["(", "-size", "1x1", "xc:#404040", "xc:#808080", "xc:#c0c0c0", "+append", ")"];

    it.each([
        { name: "forward Meta0", selection: ["-channel", "Meta0"], operation: "-gamma", extra: false, output: "Meta0", expected: "8040b55fde22" },
        { name: "inverse Meta0", selection: ["-channel", "Meta0"], operation: "+gamma", extra: false, output: "Meta0", expected: "102040819121" },
        { name: "default channels", selection: [], operation: "-gamma", extra: false, output: "Meta0", expected: "8040b55fde22" },
        { name: "reset channels", selection: ["-channel", "R", "+channel"], operation: "-gamma", extra: false, output: "Meta0", expected: "8040b55fde22" },
        { name: "Meta1", selection: ["-channel", "Meta1"], operation: "-gamma", extra: true, output: "Meta1", expected: "cac7cac7cac7" },
        { name: "red selection preserves Meta0", selection: ["-channel", "R"], operation: "-gamma", extra: false, output: "Meta0", expected: "40408080c0c0" },
        { name: "Meta1 selection preserves Meta0", selection: ["-channel", "Meta1"], operation: "-gamma", extra: true, output: "Meta0", expected: "40408080c0c0" },
        { name: "Meta0 selection preserves red", selection: ["-channel", "Meta0"], operation: "+gamma", extra: false, output: "R", expected: "505050505050" },
        { name: "RGB control", selection: [], operation: "-gamma", extra: false, output: "", expected: "8040b55fde22" },
    ])(`sync: gamma: $name`, async ({ selection, operation, extra, output, expected }) => {
        const argv = [...(output ? ["-size", "3x1", "xc:#505050", "-duplicate", "3"] : []), ...samples,
            ...(extra ? ["-size", "3x1", "xc:#a0a0a0"] : []), ...(output ? ["-combine"] : []),
            ...selection, operation, "2", "+channel",
            ...(output ? ["-channel", output, "-separate", "+channel"] : []),
            "-depth", "16", "-endian", "MSB", "gray:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
