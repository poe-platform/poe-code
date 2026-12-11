import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete big-endian RGBA stdout.

    it.each([
        ["3fff40004001ffff", "25%", "3fff4000bffeffff"],
        ["7fff80008001ffff", "50%", "7fff80007ffeffff"],
        ["bfffc000c001ffff", "75%", "bfffc0003ffeffff"],
        ["3fff40004001ffff", "16384", "3fff4000bffeffff"],
        ["7fff80008001ffff", "32768", "7fff80007ffeffff"],
        ["bfffc000c001ffff", "49152", "bfffc0003ffeffff"],
        ["7fff80008001ffff", "32767.5", "7fff7fff7ffeffff"],
    ])(`sync: solarizes xc:#%s at %s`, async (color, threshold, expected) => {
        const argv = [`xc:#${color}`, "-channel", "RGB", "-solarize", threshold!, "+channel",
            "-depth", "16", "-endian", "MSB", "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
