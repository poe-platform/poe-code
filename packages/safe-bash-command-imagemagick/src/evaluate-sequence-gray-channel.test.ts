import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Gray has one intensity channel plus alpha.
const cases = [
    { operation: "Mean", channel: "R", hex: "58585800" },
    { operation: "Median", channel: "R", hex: "66666600" },
    { operation: "Mean", channel: "", hex: "58585864" },
    { operation: "Median", channel: "RGB", hex: "66666600" },
];

    it.each(cases)(`keeps Gray $operation neutral with channel '$channel' (sync)`, async ({ operation, channel, hex }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:#b5267382", "xc:#297d3846", "-colorspace", "Gray",
            ...(channel ? ["-channel", channel] : []), "-evaluate-sequence", operation,
            "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
