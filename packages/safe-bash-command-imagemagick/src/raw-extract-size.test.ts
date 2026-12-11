import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects offset-only raw extraction before output.

    for (const coder of ["gray", "rgb"] as const) {
        it.each([
            { before: ["-extract", "+1+0"], after: [], error: true },
            { before: ["-extract", "-1-1"], after: [], error: true },
            { before: [], after: [], error: false },
            { before: ["-extract", "+1+0", "+extract"], after: [], error: false },
            { before: [], after: ["-extract", "+1+0"], error: false },
            { before: ["-extract", "3x2+0+0"], after: [], error: false },
        ])(`sync ${coder}: before=$before after=$after`, async ({ before, after, error }) => {
            const input = Uint8Array.from([10, 20, 30, 40, 50, 60].flatMap(value => coder === "rgb" ? [value, value, value] : [value]));
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map<string, Uint8Array>([["/in.raw", input], ["/out.raw", keep]]);

            const argv = ["-size", "3x2", "-depth", "8", ...before, `${coder}:/in.raw`, ...after,
                "-format", "%wx%h|%g", "-write", "info:", "-depth", "8", `${coder}:/out.raw`];

            const result = runMagickCliSync(argv, files);
            expect(result.stdout).toBe(error ? "" : "3x2|3x2+0+0");
            expect(result.stderr).toBe(error ? `magick: must specify image size for ${coder.toUpperCase()} input\n` : "");
            expect(result.exitCode).toBe(error ? 1 : 0);
            const output = files.get("/out.raw");
            expect(output).toEqual(error ? keep : input);
        });
    }
