import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI discards disassociated alpha after ordered dithering.

    it.each([
        { alpha: "disassociate", operations: ["-alpha", "activate"], expected: "0.501961" },
        { alpha: "disassociate", operations: ["-ordered-dither", "o4x4,4", "-alpha", "activate"], expected: "0" },
        { alpha: "deactivate", operations: ["-ordered-dither", "o4x4,4", "-alpha", "activate"], expected: "0.501961" },
    ])(`sync: $alpha with $operations reports $expected`, async ({ alpha, operations, expected }) => {
        const argv = ["-size", "4x4", "xc:#20406080", "-alpha", alpha, ...operations,
            "-format", "%[fx:a]", "info:"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
