import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, complete 8-bit RGBA stdout.

    it.each([
        { name: "Optimize composites translucent frames", input: ["xc:#80402080", "xc:#204080c0"], options: ["-layers", "Optimize"], hex: "804020802e4072e0" },
        { name: "OptimizeFrame preserves the original pixels", input: ["xc:#80402080", "xc:#204080c0"], options: ["-layers", "OptimizeFrame"], hex: "80402080204080c0" },
        { name: "unoptimized frames preserve the original pixels", input: ["xc:#80402080", "xc:#204080c0"], options: [], hex: "80402080204080c0" },
        { name: "Optimize preserves opaque frames", input: ["xc:red", "xc:blue"], options: ["-layers", "Optimize"], hex: "ff0000ff0000ffff" }
    ])(`sync: $name`, async ({ input, options, hex }) => {
        const argv = [...input, ...options, "-depth", "8", "rgba:-"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
