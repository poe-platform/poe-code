import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference RGBA8 bytes.

    it.each([
        ["Gray", "", "1e1e1e40"],
        ["Gray", "R", "1e1e1e80"],
        ["Gray", "A", "3c3c3c40"],
        ["Gray", "G", "3c3c3c80"],
        ["LinearGray", "", "2b2b2b40"],
        ["LinearGray", "R", "2b2b2b80"],
        ["LinearGray", "A", "3e3e3e40"],
        ["LinearGray", "G", "3e3e3e80"],
    ])(`sync: %s function respects channel %s`, async (colorspace, channel, expected) => {
        const argv = ["xc:#20406080", "-colorspace", colorspace,
            ...(channel ? ["-channel", channel] : []), "-function", "Polynomial", "0.5,0",
            "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
