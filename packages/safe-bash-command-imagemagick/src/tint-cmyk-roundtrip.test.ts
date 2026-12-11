import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, xc:#4278a280, raw 16-bit MSB output.
const tint = ["-fill", "#d65541", "-tint", "30"];
const cases = [
    { name: "tinted CMYK through sRGB back to CMYK", operations: [...tint, "-colorspace", "sRGB", "-colorspace", "CMYK"], format: "cmyka", expected: "6a570071000000008080" },
    { name: "tinted sRGB exported as CMYK", operations: [...tint, "-colorspace", "sRGB"], format: "cmyka", expected: "6a570071000000008080" },
    { name: "tinted inks without conversion", operations: tint, format: "cmyka", expected: "6a570071000000008080" },
    { name: "untinted CMYK round trip", operations: ["-colorspace", "sRGB", "-colorspace", "CMYK"], format: "cmyka", expected: "97b4425f00005d5d8080" },
    { name: "tinted sRGB exported as RGBA", operations: [...tint, "-colorspace", "sRGB"], format: "rgba", expected: "9b72ffffffff8080" },
];

    it.each(cases)(`sync: matches native $name`, async ({ operations, format, expected }) => {
        const files = new Map<string, Uint8Array>();

        const target = "/out";
        const argv = ["xc:#4278a280", "-colorspace", "CMYK", ...operations, "-depth", "16", "-endian", "MSB", `${format}:${target}`];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
