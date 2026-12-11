import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete big-endian output from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { pattern: "horizontal", options: ["-tile-offset", "+1+2"], expected: "ffffffffffffffffff000000" },
        { pattern: "horizontal", options: ["-tile-offset", "-1-1"], expected: "ffffffffffffffffffffffff" },
        { pattern: "horizontal", options: ["-tile-offset", "+0+0"], expected: "00000000ffffffffffffffff" },
        { pattern: "horizontal", options: ["-tile-offset", "+1+2", "+tile-offset"], expected: "00000000ffffffffffffffff" },
        { pattern: "horizontal", options: [], expected: "00000000ffffffffffffffff" },
        { pattern: "left45", options: ["-tile-offset", "+1+2"], expected: "ffffffffffffffffff00ffff" },
        { pattern: "left45", options: ["-tile-offset", "-1-1"], expected: "00ffffffff00ffffffff00ff" },
        { pattern: "left45", options: ["-tile-offset", "-7-7"], expected: "00ffffffffffffffffffffff" },
        { pattern: "left45", options: ["-tile-offset", "+9+9"], expected: "ffffffffffffffffffffffff" },
        { pattern: "left45", options: ["-tile-offset", "-9-9"], expected: "ffffffffffffffffffffffff" },
    ])(`sync: pattern:$pattern $options`, async ({ pattern, options, expected }) => {
        const argv = ["-size", "4x3", ...options, `pattern:${pattern}`, "-depth", "8", "gray:-"];

        const files = new Map<string, Uint8Array>();
        const chunks: Uint8Array[] = [];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
