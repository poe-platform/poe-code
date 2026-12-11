import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: inspect alpha before reactivation, which can hide
// the discarded channel by initializing opaque samples.

    it.each([
        { alpha: "disassociate", operations: [], expected: "srgb  4.0/0.501961" },
        { alpha: "disassociate", operations: ["-blue-shift", "1"], expected: "srgb  3.0/1" },
        { alpha: "disassociate", operations: ["-blue-shift", "1", "-alpha", "activate"], expected: "srgba 4.0/0" },
        { alpha: "disassociate", operations: ["-blue-shift", "1", "-alpha", "on"], expected: "srgba 4.0/1" },
        ...["on", "associate", "deactivate", "discrete"].map(alpha => ({
            alpha, operations: ["-blue-shift", "1"], expected: "srgba 4.0/0.501961"
        }))
    ])(`sync: $alpha with $operations reports $expected`, async ({ alpha, operations, expected }) => {
        const argv = ["xc:#4080c080", "-alpha", alpha, ...operations,
            "-format", "%[channels]/%[fx:p{0,0}.a]", "info:"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
