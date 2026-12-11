import { expect, it } from "vitest";

import { runCompareCliSync } from "./index.js";

// Exact stderr captured with ImageMagick 7.1.2-35 Q16-HDRI and these 4x2 PGM samples.
for (const [input, stderr, exitCode] of [
    ["a.pgm", "0 (0)", 0],
    ["b.pgm", "14538.1 (0.221837)", 1]
] as const) {

        it(`preserves native metric bytes for ${input} through sync`, async () => {
            const a = Uint8Array.from([...new TextEncoder().encode("P5\n4 2\n255\n"), 10, 20, 30, 40, 50, 60, 70, 80]);
            const b = a.slice();
            b[b.length - 5] = 200;
            const files = new Map([["a.pgm", a], ["b.pgm", b]]);

            const argv = ["-metric", "RMSE", "a.pgm", input, "diff.ppm"];
            {
                const result = runCompareCliSync(argv, files);
                expect(result).toEqual({ exitCode, stdout: "", stderr });
            }
        });

}
