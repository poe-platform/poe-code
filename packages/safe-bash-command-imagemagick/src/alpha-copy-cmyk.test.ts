import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI output, with the generated alpha plane isolated.

    for (const depth of [8, 16]) {
        it.each([
            { space: "CMYK", alpha: "Copy", intensity: "", expected: "683e" },
            { space: "CMYK", alpha: "Copy", intensity: "Average", expected: "6555" },
            { space: "CMYK", alpha: "Shape", intensity: "", expected: "683e" },
            { space: "CMYK", alpha: "Shape", intensity: "Average", expected: "6555" },
            { space: "sRGB", alpha: "Copy", intensity: "", expected: "4c2d" },
            { space: "sRGB", alpha: "Copy", intensity: "Average", expected: "4da3" },
            { space: "sRGB", alpha: "Shape", intensity: "", expected: "4c2d" },
            { space: "sRGB", alpha: "Shape", intensity: "Average", expected: "4da3" },
            { space: "CMYK", alpha: "", intensity: "", expected: "6060" },
        ])(`sync, ${depth}-bit: $space alpha=$alpha intensity=$intensity`, async ({ space, alpha, intensity, expected }) => {
            const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

            const argv = ["xc:#80402860", "-colorspace", space,
                ...(intensity ? ["-intensity", intensity] : []), ...(alpha ? ["-alpha", alpha] : []),
                "-channel", "A", "-separate", "+channel", "-depth", String(depth), "-endian", "MSB", "gray:out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe("");
            const output = files.get("out")!;
            expect(Buffer.from(output).toString("hex")).toBe(depth === 16 ? expected
                : Math.round(Number.parseInt(expected, 16) / 257).toString(16).padStart(2, "0"));
        });
    }
