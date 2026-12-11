import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const colorspace of ["HSL", "Lab", "sRGB", "CMYK"]) {
        // Native ImageMagick 7.1.2-35 Q16-HDRI: Off discards alpha; Deactivate retains it.
        it.each([
            { alpha: "Off", expected: "20406000" },
            { alpha: "Deactivate", expected: "20406080" },
        ])(`sync: ${colorspace} $alpha followed by Activate and sRGB conversion`, async ({ alpha, expected }) => {
            const argv = ["xc:#20406080", "-colorspace", colorspace, "-alpha", alpha,
                "-alpha", "activate", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
