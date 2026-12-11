import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw big-endian RGBA samples.

    it.each([
        { colorspace: "Lab", interpolation: "bilinear", hex: "7d0271d1841e77fc97b363e2722cb254" },
        { colorspace: "Lab", interpolation: "mesh", hex: "7d0271d1841e77fc97b363e2722cb254" },
        { colorspace: "Lab", interpolation: "average", hex: "8628773576b481818628773576b48181" },
        { colorspace: "Lab", interpolation: "integer", hex: "70b0a00e527933339ba1a00e5279cfcf" },
        { colorspace: "sRGB", interpolation: "bilinear", hex: "5dfe853a7b9d77fc31b192c29041b254" },
    ])(`sync: $interpolation CLUT with a $colorspace lookup retains Q16 precision`, async ({ colorspace, interpolation, hex }) => {
        const argv = ["(", "xc:#173e5970", "xc:#b56829cf", "+append", "-colorspace", "sRGB", ")",
            "(", "(", "xc:#7258b433", "xc:#2ba761cf", "+append", ")", "-colorspace", colorspace, ")",
            "-interpolate", interpolation, "-clut", "+channel", "-colorspace", "sRGB", "-depth", "16", "-endian", "MSB",
            `rgba:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(hex);
    });
