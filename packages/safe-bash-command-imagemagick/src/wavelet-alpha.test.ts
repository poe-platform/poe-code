import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each(["sRGB", "HSL", "CMYK"])(`matches native wavelet alpha retention in %s (sync)`, async space => {
        for (const alpha of ["disassociate", "deactivate", "associate", "discrete", "on"]) {
            for (const threshold of [undefined, "0", "20%"] as const) {

                const args = ["-size", "5x3", "xc:#20406080", "-colorspace", space, "-alpha", alpha,
                    ...(threshold === undefined ? [] : ["-wavelet-denoise", threshold]),
                    "-alpha", "activate", "-format", "%[fx:a]", "info:"];

                const result = runConvertCliSync(args, new Map());
                expect(result.exitCode, result.stderr).toBe(0);
                expect(result.stderr).toBe("");
                // Native drops disassociated opacity even at zero threshold.
                expect(result.stdout, `${alpha}, ${threshold}`).toBe(alpha === "disassociate" && threshold !== undefined ? "0" : "0.501961");
            }
        }
    });
