import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: quantize disassociated RGB without alpha weighting.

    it.each([
        { name: "transparent RGB", input: ["xc:#12345600"], colors: ["-colors", "3"], output: ["-depth", "8", "rgb:-"], hex: "ffffff" },
        { name: "collapsed palette bytes", input: ["xc:#12345600", "xc:#8ab9cd80", "+append"], colors: ["-colors", "3"], output: ["-depth", "8", "rgb:-"], hex: "ffffffffffff" },
        { name: "collapsed palette width", input: ["xc:#12345600", "xc:#8ab9cd80", "+append"], colors: ["-colors", "3"], output: ["-unique-colors", "-format", "%w", "info:"], hex: "31" },
        { name: "unquantized control", input: ["xc:#12345600"], colors: [], output: ["-depth", "8", "rgb:-"], hex: "ffffff" },
        { name: "translucent control", input: ["xc:#12345680"], colors: ["-colors", "3"], output: ["-depth", "8", "rgb:-"], hex: "2468ab" },
    ])(`sync: $name`, async ({ input, colors, output, hex }) => {
        const args = [...input, "-alpha", "disassociate", ...colors, ...output];
        const chunks: Uint8Array[] = [];

        const result = runConvertCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : typeof result.stdout === "string" ? Buffer.from(result.stdout) : Buffer.concat(chunks);
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
