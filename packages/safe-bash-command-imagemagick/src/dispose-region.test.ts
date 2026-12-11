import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

    it.each([
        { name: "negates the disposal canvas", operations: ["-layers", "Dispose", "-negate"], expected: "000000ffcc99667fcc99667f" },
        { name: "converts the disposal canvas", operations: ["-layers", "Dispose", "-colorspace", "sRGB"], expected: "ffffff003366998033669980" },
        { name: "preserves explicit region reset before negate", operations: ["-layers", "Dispose", "+region", "-negate"], expected: "000000ffcc99667fcc99667f" },
        { name: "preserves explicit region reset before colorspace", operations: ["-layers", "Dispose", "+region", "-colorspace", "sRGB"], expected: "ffffff003366998033669980" },
        { name: "preserves selection without disposal", operations: ["-negate"], expected: "cc99667f39434d80" }
    ])(`sync: $name`, async ({ operations, expected }) => {
        const argv = ["(", "-size", "2x1", "xc:#33669980", "-region", "1x1+0+0", "-repage", "3x1+1+0", ")", ...operations, "-depth", "8", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
