import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, big-endian 16-bit gray output.

    it.each([
        { statistic: "Mean", extract: false, expected: "000000000000" },
        { statistic: "Gradient", extract: false, expected: "000000000000" },
        { statistic: "", extract: false, expected: "40408080c0c0" },
        { statistic: "Mean", extract: true, expected: "ffffffffffff" },
    ])(`sync: reads disassociated alpha after $statistic (extract=$extract)`, async ({ statistic, extract, expected }) => {
        const argv = ["xc:#8020c040", "xc:#20e05080", "xc:#d03070c0", "+append", "-alpha", "disassociate",
            ...(statistic ? ["-statistic", statistic, "3x1"] : []),
            ...(extract ? ["-alpha", "extract"] : ["-channel", "A", "-separate", "+channel"]),
            "-depth", "16", "-endian", "MSB", "gray:-"];

        const files = new Map<string, Uint8Array>();
        const stdout: Buffer[] = [];
        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(typeof result.stderr === "string" ? result.stderr : stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
