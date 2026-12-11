import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    // Native ImageMagick 7 Q16-HDRI RGBA8 results; alpha remains 0xc0.
    it.each([
        { channel: "Gray", clamp: true, expected: "404040c0" },
        { channel: "R", clamp: true, expected: "404040c0" },
        { channel: "G", clamp: true, expected: "454545c0" },
        { channel: "B", clamp: true, expected: "454545c0" },
        { channel: "R", clamp: false, expected: "454545c0" },
        { channel: "RGB", clamp: true, expected: "404040c0" },
    ])(`sync: grayscale -channel $channel, clamp=$clamp`, async ({ channel, clamp, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#464263c0", "-colorspace", "Gray", "-channel", channel,
            "-evaluate", "multiply", "4", ...(clamp ? ["-clamp"] : []),
            "-evaluate", "divide", "4", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
