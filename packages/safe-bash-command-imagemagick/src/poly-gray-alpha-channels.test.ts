import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference pixels, RGBA16 big-endian.

    it.each([
        { space: "Gray", channel: "Red", expected: "5cfbab6b16561c1c" },
        { space: "Gray", channel: "Alpha", expected: "05c6ab6b16561c1c" },
        { space: "Gray", channel: "", expected: "5cfbab6b16561c1c" },
        { space: "sRGB", channel: "Red", expected: "8e0e0f9016561c1c" },
    ])(`sync: poly with $space second input selecting $channel`, async ({ space, channel, expected }) => {
        const argv = ["(", "xc:#173e5970", "-colorspace", "sRGB", ")",
            "(", "xc:#b56829cf", "-colorspace", space, ...(channel ? ["-channel", channel] : []), ")",
            "-poly", "0.25,1,0.75,1", "+channel", "-colorspace", "sRGB",
            "-depth", "16", "-endian", "MSB", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
