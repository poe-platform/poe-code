import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["80x0+1+", "80x0+1-", "80x0+1", "80x0+1+4"])(`preserves shadow sigma and offsets for %s (sync)`, async geometry => {
        for (const format of ["info", "rgba"] as const) {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", original]]);

            const args = ["-size", "3x2", "xc:#5080c080", "-background", "#d04020", "-shadow", geometry,
                "-depth", "8", "-format", "%wx%h %g %[channels];", `${format}:/out`];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            // ImageMagick 7.1.2-35: omitted y defaults to four, including a bare final sign.
            if (format === "info") expect(new TextDecoder().decode(output)).toBe("3x2 4x6+1+4 srgba 4.0;");
            else expect(output).toEqual(Uint8Array.from({ length: 6 * 4 }, (_, i) => [208, 64, 32, 102][i % 4]!));
        }
    });
