import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference RGBA8 bytes for undithered CMYK.

    it.each([
        { name: "default", selection: [], expected: "408080ff" },
        { name: "CMY", selection: ["-channel", "CMY"], expected: "50a0a0ff" },
        { name: "CMYK", selection: ["-channel", "CMYK"], expected: "408080ff" },
        { name: "K", selection: ["-channel", "K"], expected: "406680ff" },
        { name: "reset", selection: ["-channel", "CMY", "+channel"], expected: "408080ff" },
    ])(`sync: undithered CMYK posterization with $name channels`, async ({ selection, expected }) => {
        const argv = ["xc:#5080a0", "-colorspace", "CMYK", ...selection,
            "+dither", "-posterize", "3", "+channel", "-colorspace", "sRGB", "-depth", "8",
            "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
