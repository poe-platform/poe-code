import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI drops disassociated alpha even when
// solarize changes no samples; Discrete and Deactivate retain their channels.

    it.each([
        { alpha: "disassociate", operations: [], expected: "srgb  4.0|0.501961" },
        { alpha: "disassociate", operations: ["-alpha", "activate"], expected: "srgba 4.0|0.501961" },
        ...["30%", "100%"].flatMap(threshold => [
            { alpha: "disassociate", operations: ["-solarize", threshold], expected: "srgb  3.0|1" },
            { alpha: "disassociate", operations: ["-solarize", threshold, "-alpha", "activate"], expected: "srgba 4.0|0" },
            { alpha: "disassociate", operations: ["-solarize", threshold, "-alpha", "on"], expected: "srgba 4.0|1" }
        ]),
        ...["discrete", "on"].map(alpha => ({
            alpha, operations: ["-solarize", "30%", "-alpha", "activate"], expected: "srgba 4.0|0.498039"
        })),
        ...["deactivate", "associate"].map(alpha => ({
            alpha, operations: ["-solarize", "30%", "-alpha", "activate"], expected: "srgba 4.0|0.501961"
        }))
    ])(`sync: $alpha with $operations reports $expected`, async ({ alpha, operations, expected }) => {
        const argv = ["-size", "3x2", "xc:#20406080", "-alpha", alpha, ...operations,
            "-format", "%[channels]|%[fx:a]", "info:"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
