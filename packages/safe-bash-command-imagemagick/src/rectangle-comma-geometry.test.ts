import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI dimensions, canvas, and offsets.

    for (const geometry of ["1x2", "1x2,3", "1x2,"]) {
        it.each([
            ["-shave", "7x3 9,5,+2,+1"],
            ["-border", "11x11 13,13,+2,+1"],
            ["-frame", "11x11 13,13,+2,+1"],
        ])(`preserves rectangle dimensions for %s ${geometry} (sync)`, async (operation, expected) => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", keep]]);

            const args = ["-size", "9x7", "xc:red", "-repage", "11x9+2+1", operation, geometry, "-format", "%wx%h %W,%H,%X,%Y", "info:/out"];

            const result = runMagickCliSync(args, files);
            expect({ ...result, stdout: result.stdout, stderr: result.stderr })
                .toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }
