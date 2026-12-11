import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference RGBA8 bytes.

    it.each([
        { name: "identity", selection: [], coefficients: "1,0", expected: "20406080" },
        { name: "default inks and alpha", selection: [], coefficients: "0.5,0", expected: "7592b040" },
        { name: "cyan", selection: ["-channel", "R"], coefficients: "0.5,0", expected: "40406080" },
        { name: "alpha", selection: ["-channel", "A"], coefficients: "0.5,0", expected: "20406040" },
        { name: "magenta", selection: ["-channel", "G"], coefficients: "0.5,0", expected: "20506080" },
        { name: "black", selection: ["-channel", "K"], coefficients: "0.5,0", expected: "3b75b080" },
        { name: "explicit Default", selection: ["-channel", "Default"], coefficients: "0.5,0", expected: "7592b040" },
        { name: "All", selection: ["-channel", "All"], coefficients: "0.5,0", expected: "7592b040" },
        { name: "reset selection", selection: ["-channel", "A", "+channel"], coefficients: "0.5,0", expected: "7592b040" },
    ])(`sync: Polynomial transforms CMYK $name`, async ({ selection, coefficients, expected }) => {
        const argv = ["xc:#20406080", "-colorspace", "CMYK", ...selection,
            "-function", "Polynomial", coefficients, "+channel", "-colorspace", "sRGB", "-depth", "8",
            "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
