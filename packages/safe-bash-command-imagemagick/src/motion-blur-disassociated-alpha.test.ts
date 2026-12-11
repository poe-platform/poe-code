import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI discards disassociated alpha even at zero sigma.

for (const geometry of [undefined, "2x1+0", "2x0+0"])
it.each(["disassociate", "deactivate", "off", "associate", "discrete"])(
    `sync: reactivates %s alpha after motion blur ${geometry ?? "control"}`,
    async alpha => {
        const args = ["-size", "5x3", "xc:#20406080", "-alpha", alpha,
            ...(geometry ? ["-motion-blur", geometry] : []),
            "-alpha", "activate", "-format", "%[fx:p{2,1}.a]", "info:"];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
            alpha === "off" || alpha === "disassociate" && geometry !== undefined ? "0" : "0.501961"
        );
    }
);
