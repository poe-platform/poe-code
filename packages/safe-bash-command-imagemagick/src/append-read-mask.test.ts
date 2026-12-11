import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI clears read-mask selection during append.
const cases = [
    { name: "mask before append", before: ["-read-mask", "xc:white"], after: [], expected: "0" },
    { name: "mask after append", before: [], after: ["-read-mask", "xc:white"], expected: "0.12549" },
    { name: "mask removed after append", before: ["-read-mask", "xc:white"], after: ["+read-mask"], expected: "0.12549" },
    { name: "unmasked control", before: [], after: [], expected: "0.12549" },
    { name: "pixels after removing mask", before: ["-read-mask", "xc:white"], after: ["+read-mask"], raw: true, expected: "2060b080" },
];

    for (const operation of ["-append", "+append"]) {
        it.each(cases)(`matches single-frame ${operation} read masks: $name, sync`, async ({ before, after, raw, expected }) => {
            const files = new Map([["out", Buffer.from("KEEP")]]);

            const argv = ["xc:#2060b080", ...before, operation, ...after,
                ...(raw ? ["-depth", "8", "rgba:out"] : ["-format", "%[fx:mean.r]", "info:out"])];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe("");
            const bytes = files.get("out")!;
            expect(Buffer.from(bytes).toString(raw ? "hex" : "utf8")).toBe(expected);
        });
    }
