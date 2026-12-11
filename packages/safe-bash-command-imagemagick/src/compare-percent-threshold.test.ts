import { expect, it } from "vitest";

import { runCompareCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI accepts '%' without scaling either threshold.

    for (const [similarity, dissimilarity, stopped, warning] of [
        ["1%", "1", true, false],
        ["3%", "1", true, false],
        ["0.03", "1", false, false],
        ["0.032", "1", true, false],
        ["0.2", "1%", true, false],
        ["0.2", "0.032", true, false],
        ["0.2", "0.03", true, true],
        ["0.2", "0.03%", true, true],
        ["0.2", "0.032%", true, false]
    ] as const) {
        it(`sync compares with similarity ${similarity} and dissimilarity ${dissimilarity}`, async () => {
            const files = new Map([
                ["two.pgm", new TextEncoder().encode("P2\n1 2\n255\n120 128\n")],
                ["gray.pgm", new TextEncoder().encode("P2\n1 1\n255\n128\n")]
            ]);

            const args = ["-metric", "RMSE", "-subimage-search", "-similarity-threshold", similarity,
                "-dissimilarity-threshold", dissimilarity, "two.pgm", "gray.pgm", "null:"];

            const result = runCompareCliSync(args, files);
            expect(result).toEqual({
                exitCode: stopped ? 1 : 0,
                stdout: "",
                stderr: (stopped ? "2056 (0.0313725) @ 0,0 [0.0313725]" : "0 (0) @ 0,1 [0]")
                    + (warning ? "compare: images too dissimilar 'two.pgm'\n" : "")
            });
        });
    }
