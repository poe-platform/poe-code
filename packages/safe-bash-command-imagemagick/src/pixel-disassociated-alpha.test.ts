import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI omits disassociated alpha from
// pixel colors while preserving its sample for FX expressions.

    it.each([
        { alpha: "disassociate", expected: "Undefined|srgb  4.0|srgb(50%,100%,150%)|0.501961" },
        { alpha: "on", expected: "Blend|srgba 4.0|srgba(64,128,192,0.501961)|0.501961" }
    ])(`sync: formatted pixel with alpha $alpha`, async ({ alpha, expected }) => {
        const argv = ["xc:#4080c080", "-alpha", alpha, "-format", "%A|%[channels]|%[pixel:p{0,0}]|%[fx:p{0,0}.a]", "info:"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
