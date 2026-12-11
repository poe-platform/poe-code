import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI raw RGBA output, including the sRGB control.

    it.each([
        ["HSL", "33b820b7"],
        ["Lab", "935269b7"],
        ["XYZ", "8e5282b7"],
        ["HWB", "33b820b7"],
        ["sRGB", "705068b7"],
    ])(`sync: converts polynomial results from %s to sRGB`, async (space, expected) => {

        const args = ["xc:#2060b080", "xc:#c04020ed", "-colorspace", space,
            "-poly", ".5,1,.5,1", "-colorspace", "sRGB", "-depth", "8", "rgba:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
