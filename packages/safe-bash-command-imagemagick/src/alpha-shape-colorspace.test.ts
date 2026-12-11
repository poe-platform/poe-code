import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI isolated color-plane output.

    it.each([
        { space: "HSL", channel: "R", shape: true, expected: "ff" },
        { space: "Lab", channel: "R", shape: true, expected: "ff" },
        { space: "CMYK", channel: "K", shape: true, expected: "00" },
        { space: "HSL", channel: "R", shape: false, expected: "0c" },
        { space: "Lab", channel: "R", shape: false, expected: "59" },
        { space: "CMYK", channel: "K", shape: false, expected: "7f" },
        { space: "sRGB", channel: "R", shape: true, expected: "ff" },
    ])(`sync: $space channel $channel with Shape=$shape`, async ({ space, channel, shape, expected }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const argv = ["xc:#80402860", "-colorspace", space, ...(shape ? ["-alpha", "Shape"] : []),
            "-channel", channel, "-separate", "+channel", "+append", "-depth", "8", "gray:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
