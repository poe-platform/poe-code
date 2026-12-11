import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const format of ["info", "rgba"] as const) {
        it.each(["(80x0+1+2)", "80x0+1+2#", "80x0#+1+2", "80x0+1+2@", "80x0+1+2"])(
            `preserves shadow geometry and pixels for %s (sync, ${format})`, async geometry => {
                const sentinel = new TextEncoder().encode("KEEP");
                const files = new Map([["/out", sentinel]]);

                const argv = ["-size", "3x2", "xc:#5080c080", "-background", "#d04020", "-shadow", geometry,
                    "-format", "%wx%h %g %[channels];", "-depth", "8", `${format}:/out`];

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const output = files.get("/out")!;
                if (format === "info") {
                    // ImageMagick 7.1.2-35 Q16-HDRI geometry and channel output.
                    expect(new TextDecoder().decode(output)).toBe("3x2 4x4+1+2 srgba 4.0;");
                } else {
                    // Zero blur preserves six pixels with background RGB and 80% of source alpha.
                    expect(output).toEqual(Uint8Array.from(Array.from({ length: 6 }, () => [208, 64, 32, 102]).flat()));
                }
            }
        );
    }
