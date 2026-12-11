import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI includes retained alpha in hex pixel expressions.

    for (const depth of [8, 16]) {
        it.each(["discrete", "deactivate", "off", "on"])(`sync: ${depth}-bit hex pixel after alpha %s`, async alpha => {

            const argv = ["xc:#2878a080", "-alpha", alpha, "-depth", String(depth), "-format", "%[channels] %[hex:p{0,0}]", "info:"];

            const result = runMagickCliSync(argv, new Map());
            const hex = depth === 8 ? "2878A0" : "28287878A0A0";
            const expected = alpha === "off" ? `srgb  3.0 ${hex}` : `srgba 4.0 ${hex}${depth === 8 ? "80" : "8080"}`;
            expect({ ...result }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
        });
    }
