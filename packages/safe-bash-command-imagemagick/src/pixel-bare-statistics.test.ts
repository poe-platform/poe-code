import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: bare statistics are zero in the red
// component of pixel expressions; image-qualified and scalar FX values differ.

    it.each([
        ["pixel:mean", "srgb(0,85,85)"],
        ["pixel:mean.r", "srgb(0,255,255)"],
        ["pixel:maxima", "srgb(0,255,255)"],
        ["pixel:u.mean", "srgb(85,85,85)"],
        ["fx:mean", "0.333333"],
        ["pixel:0.5", "srgb(50%,50%,50%)"],
        ["pixel:mean+u.mean", "srgb(85,170,170)"],
    ])(`sync: formats red pixel %s`, async (property, expected) => {
        const argv = ["xc:red", "-format", `%[${property}]`, "info:"];

        let result;
        {
            result = runMagickCliSync(argv, new Map());
        }
        expect(result).toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
    });
