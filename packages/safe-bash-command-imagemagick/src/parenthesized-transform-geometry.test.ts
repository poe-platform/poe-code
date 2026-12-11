import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI output for the PPM below.
const cases = [
    { operation: "-roll", geometry: "+1-1", output: ["-depth", "8", "rgb:/out"],
        expected: "6b88a56683a0bddaf714314ec7e401c2dffc193653708daa0f2c490a2744617e9bb8d5f2", encoding: "hex" },
    { operation: "-chop", geometry: "2x1+1+1", output: ["-format", "%wx%h %g %X %Y;", "info:/out"],
        expected: "2x2 2x2+0+0 +0 +0;", encoding: "utf8" },
    { operation: "-splice", geometry: "2x1+1+1", output: ["-format", "%wx%h %g %X %Y;", "info:/out"],
        expected: "6x4 6x4+0+0 +0 +0;", encoding: "utf8" },
] as const;

    for (const wrapped of [true, false]) {
        it.each(cases)(`applies $operation geometry (sync, parentheses=${wrapped})`, async ({ operation, geometry, output, expected, encoding }) => {
            const input = Uint8Array.from([
                ...new TextEncoder().encode("P6\n4 3\n255\n"),
                ...Array.from({ length: 36 }, (_, i) => (29 * i + 10) % 256),
            ]);

            const files = new Map([["/in.ppm", input]]);
            const argv = ["/in.ppm", operation, wrapped ? `(${geometry})` : geometry, ...output];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe("");
            const bytes = files.get("/out")!;
            expect(Buffer.from(bytes).toString(encoding)).toBe(expected);
        });
    }
