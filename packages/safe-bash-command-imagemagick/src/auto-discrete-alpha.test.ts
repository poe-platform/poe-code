import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete big-endian 16-bit output.
const cases = [
    { operation: "-auto-gamma", alpha: "Discrete", extract: false, expected: "50625c8f79c5ffff70e882019108ffff" },
    { operation: "-auto-gamma", alpha: "Discrete", extract: true, expected: "8201b69b" },
    { operation: "-auto-level", alpha: "Discrete", extract: false, expected: "000013b14ec5ffff3b13627689d8ffff" },
    { operation: "-auto-level", alpha: "Discrete", extract: true, expected: "6276ffff" },
    { operation: "-auto-gamma", alpha: "", extract: false, expected: "50625c8f79c5820170e882019108b69b" },
    { operation: "-auto-level", alpha: "", extract: false, expected: "000013b14ec562763b13627689d8ffff" },
    { operation: "-auto-gamma", alpha: "Deactivate", extract: false, expected: "5ce66919859dffff7d108d7d9bb3ffff" },
    { operation: "-auto-level", alpha: "Deactivate", extract: false, expected: "000024929249ffff6db6b6dbffffffff" },
];

    it.each(cases)(`sync: $operation with alpha '$alpha', extract=$extract`, async ({ operation, alpha, extract, expected }) => {
        const argv = ["xc:#18203840", "xc:#30405080", "+append", ...(alpha ? ["-alpha", alpha] : []), operation,
            ...(extract ? ["-alpha", "activate", "-alpha", "extract"] : []), "-depth", "16", "-endian", "MSB",
            `${extract ? "gray" : "rgba"}:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
