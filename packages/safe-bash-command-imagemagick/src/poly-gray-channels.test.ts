import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI logical Gray channel selection.

    it.each([
        ["#808080c0", "A", "ffffffc0"],
        ["#808080c0", "R", "80808000"],
        ["#808080c0", "G", "ffffff00"],
        ["#808080c0", "", "808080c0"],
        ["#40802080", "", "6b6b6b80"],
        ["#40802080", "A", "ffffff80"],
        ["#40802080", "R", "6b6b6b00"],
        ["#40802080", "G", "ffffff00"],
    ])(`sync: applies Gray polynomial to %s with channel %s`, async (color, channel, expected) => {

        const args = [`xc:${color}`, "-colorspace", "Gray",
            ...(channel ? ["-channel", channel] : []),
            "-poly", "1,1", "+channel", "-depth", "8", "rgba:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
