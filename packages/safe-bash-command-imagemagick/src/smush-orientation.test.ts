import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Expected destinations from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { name: "retains orientation", orientation: "RightTop", operations: ["-smush", "0"], format: "%[orientation];", expected: "RightTop;" },
        { name: "auto-orients the result", orientation: "RightTop", operations: ["-smush", "0", "-auto-orient"], format: "%wx%h %g %[colorspace] %[channels];", expected: "5x3 5x3+0+0 sRGB srgba 4.0;" },
        { name: "leaves undefined orientation unchanged", orientation: "Undefined", operations: ["-smush", "0", "-auto-orient"], format: "%wx%h %g %[colorspace] %[channels];", expected: "3x5 3x5+0+0 sRGB srgba 4.0;" },
        { name: "retains orientation without smush", orientation: "RightTop", operations: [], format: "%[orientation];", expected: "RightTop;RightTop;" },
    ])(`sync: $name`, async ({ orientation, operations, format, expected }) => {
        const argv = ["(", "-size", "2x3", "xc:#8040c080", "-orient", orientation, ")", "-size", "3x2", "xc:#30905040", ...operations, "-format", format, "info:/out"];

        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
