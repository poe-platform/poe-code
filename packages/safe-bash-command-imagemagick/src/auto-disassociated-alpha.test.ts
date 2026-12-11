import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete stdout, including 16-bit MSB pixels.
const cases = [
    { operation: "-auto-gamma", output: "info", expected: "srgb  3.0" },
    { operation: "-auto-gamma", output: "gray", expected: "00000000" },
    { operation: "-auto-level", output: "info", expected: "srgb  3.0" },
    { operation: "-auto-level", output: "gray", expected: "00000000" },
    { operation: "-auto-gamma", output: "gray", neutral: true, expected: "0000" },
    { operation: "", output: "info", expected: "srgb  4.0" },
    { operation: "", output: "gray", expected: "40408080" },
    { operation: "-auto-gamma", output: "rgba", neutral: true, expected: "ffffffffffffffff" },
];

    it.each(cases)(`sync: $operation after Disassociate, $output, neutral=$neutral`, async ({ operation, output, neutral, expected }) => {
        const text = output === "info";
        const argv = [...(neutral ? ["xc:#80808080"] : ["xc:#18203840", "xc:#30405080", "+append"]),
            "-alpha", "Disassociate", ...(operation ? [operation] : []),
            ...(output === "gray" ? ["-alpha", "activate", "-alpha", "extract"] : []),
            ...(text ? ["-format", "%[channels]"] : ["-depth", "16", "-endian", "MSB"]),
            `${output}:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const actual = Buffer.from(files.get("/out")!).toString(text ? "utf8" : "hex");
        expect(actual).toBe(expected);
    });
