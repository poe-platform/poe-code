import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI leaves the rectangle at its default
// dimensions when a width has a second decimal point, before reading the height.

    for (const geometry of ["1..2x1", "1.2.3x1", "1.2x1"]) {
        it.each(["-splice", "-chop"])(`sync: %s resolves rectangle width ${geometry}`, async operation => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", keep]]);

            const argv = ["-size", "3x2", "xc:red", operation, geometry, "-format", "%wx%h", "info:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const fallback = geometry !== "1.2x1";
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(operation === "-splice" ? fallback ? "6x4" : "4x3" : fallback ? "3x2" : "2x1");
            expect(result.stderr).toBe(operation === "-chop" && fallback
                ? `magick: geometry does not contain image '${geometry}'\n` : "");
        });
    }
