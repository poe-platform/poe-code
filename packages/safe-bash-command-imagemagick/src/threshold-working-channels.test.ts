import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes for xc:#804020.

    it.each([
        ["HSL", "G", "25%", "G", "ff"],
        ["HSL", "G", "75%", "G", "00"],
        ["Lab", "R", "25%", "R", "ff"],
        ["Lab", "R", "75%", "R", "00"],
        ["HSL", "G", "", "G", "99"],
        ["Lab", "R", "", "R", "59"],
        ["sRGB", "G", "25%", "G", "ff"],
        ["HSL", "R", "25%", "G", "99"],
        ["Lab", "G", "25%", "R", "59"],
    ])(`sync: thresholds %s %s at %s then separates %s`, async (colorspace, channel, threshold, output, expected) => {
        const argv = ["xc:#804020", "-colorspace", colorspace, "-channel", channel,
            ...(threshold ? ["-threshold", threshold] : []), "-channel", output, "-separate", "+channel", "-depth", "8", "gray:-"];

        const stdout = "";
        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes).toString("hex") : stdout).toBe(expected);
    });
