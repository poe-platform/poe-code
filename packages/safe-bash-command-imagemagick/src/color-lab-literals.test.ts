import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, one RGBA pixel in big-endian order.
const cases = [
    { args: ["xc:lab(50,0,0)"], hex: "77647760775cffff" },
    { args: ["xc:lab(50%,0,0)"], hex: "ffffffffffffffff" },
    { args: ["xc:cielab(50%,0,0)"], hex: "ffffffffffffffff" },
    { args: ["xc:lab(40% 10% 20%)"], hex: "fffff0fba23fffff" },
    { args: ["xc:lab(40%,10%,20%)"], hex: "fffff0fba23fffff" },
    { args: ["-size", "2x1", "xc:red", "-size", "1x2", "xc:blue", "-colorspace", "sRGB", "-background", "lab(40% 10% 20%)", "-append", "-crop", "1x1+1+1", "+repage"], hex: "fffff0fba23fffff" },
    { args: ["xc:gray50"], hex: "7f7f7f7f7f7fffff" },
];

    it.each(cases)(`matches native Lab color literals (sync): $args`, async ({ args, hex }) => {
        const files = new Map<string, Uint8Array>();

        const argv = [...args, "-colorspace", "sRGB", "-depth", "16", "-endian", "MSB", "rgba:/out"];
        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
