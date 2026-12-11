import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI output, including spelling and order.
for (const [category, expected] of [
    ["AutoThreshold", "Kapur\nOTSU\nTriangle\n"],
    ["Metric", "AE\nDPC\nDSSIM\nFuzz\nMAE\nMEPP\nMSE\nNCC\nPAE\nPDC\nPHASE\nPHASH\nPSNR\nRMSE\nSSIM\n"]
] as const) {

        it(`lists ${category} on stdout with no images (sync)`, async () => {
            for (const name of [category, category.toLowerCase()]) {
                const argv = ["-list", name];

                const files = new Map<string, Uint8Array>();

                const result = runMagickCliSync(argv, files);
                expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
            }
        });

}
