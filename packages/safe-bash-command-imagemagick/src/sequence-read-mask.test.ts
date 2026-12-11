import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI statistics for both read-mask placements.
const operators = [
    { operation: "Max", mean: "0.562745" },
    { operation: "Min", mean: "0.24902" },
    { operation: "Median", mean: "0.562745" },
    { operation: "Sum", mean: "0.811765" },
    { operation: "Mean", mean: "0.405882" },
];
const cases = operators.flatMap(({ operation, mean }) => [
    { operation, placement: "first", clear: false, expected: "0" },
    { operation, placement: "second", clear: false, expected: "0" },
    { operation, placement: "first", clear: true, expected: mean },
    { operation, placement: "second", clear: true, expected: mean },
    { operation, placement: "none", clear: false, expected: mean },
]);

    it.each(cases)(`matches native $operation with $placement read mask (clear=$clear), sync`, async ({ operation, placement, clear, expected }) => {
        const files = new Map([
            ["a.ppm", Buffer.from("P3\n2 1\n255\n13 30 79 235 153 61\n")],
            ["c.ppm", Buffer.from("P3\n2 1\n255\n52 73 91 114 137 180\n")],
            ["mask.pgm", Buffer.from("P2\n2 1\n255\n255 0\n")],
            ["out", Buffer.from("KEEP")],
        ]);

        const argv = ["(", "a.ppm", ...(placement === "first" ? ["-read-mask", "mask.pgm"] : []), ")",
            "(", "c.ppm", ...(placement === "second" ? ["-read-mask", "mask.pgm"] : []), ")",
            "-evaluate-sequence", operation, ...(clear ? ["+read-mask"] : []), "-format", "%[fx:mean.r]", "info:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("utf8")).toBe(expected);
    });
