import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runCompareCli, runCompareCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI; confirmed with 7.1.2-36.
// MagickWand/compare.c uses >= for explicit error metrics, even at zero.
for (const depth of [8, 16]) {
    const files = new Map([
        ["search.pgm", Buffer.from(depth === 8 ? "50350a3320320a3235350a64788880808c" : "50350a3320320a36353533350a646478788888808080808c8c", "hex")],
        ["patch.pgm", Buffer.from(depth === 8 ? "50350a3120310a3235350a80" : "50350a3120310a36353533350a8080", "hex")]
    ]);
    for (const [name, options, exitCode, warning] of [
        ["default", [], 0, false],
        ["zero", ["-dissimilarity-threshold", "0"], 0, true],
        ["plus", ["-dissimilarity-threshold", "0", "+dissimilarity-threshold"], 0, true],
        ["quiet", ["-dissimilarity-threshold", "0", "-quiet"], 0, false],
        ["regard", ["-dissimilarity-threshold", "0", "-regard-warnings"], 2, true],
        ["quiet regard", ["-dissimilarity-threshold", "0", "-quiet", "-regard-warnings"], 2, false]
    ] as const) {
        it(`preserves ${depth}-bit exact gray RMSE diagnostics with ${name}`, () => {
            expect(runCompareCliSync(["-metric", "RMSE", "-subimage-search", ...options, "search.pgm", "patch.pgm", "null:"], new Map(files)))
                .toEqual({ exitCode, stdout: "", stderr: "0 (0) @ 0,1 [0]" + (warning ? "compare: images too dissimilar 'search.pgm'\n" : "") });
        });
    }

    it(`preserves ${depth}-bit positive early-stop diagnostics`, () => {
        for (const [options, exitCode, warning] of [
            [[], 1, true],
            [["-quiet"], 1, false],
            [["-regard-warnings"], 2, true]
        ] as const) {
            expect(runCompareCliSync(["-metric", "RMSE", "-subimage-search", "-similarity-threshold", "0.04", "-dissimilarity-threshold", "0.01", ...options, "search.pgm", "patch.pgm", "null:"], new Map(files)))
                .toEqual({ exitCode, stdout: "", stderr: "2056 (0.0313725) @ 1,0 [0.0313725]" + (warning ? "compare: images too dissimilar 'search.pgm'\n" : "") });
        }
    });

    it(`preserves the ${depth}-bit warning through retained filesystem execution`, async () => {
        const filesystem = createMemoryFuseFileSystem();
        try {
            for (const [name, data] of files) await writeFuseFile(filesystem, `/${name}`, data);
            expect(await runCompareCli(["-metric", "RMSE", "-subimage-search", "-dissimilarity-threshold", "0", "search.pgm", "patch.pgm", "null:"], { filesystem, cwd: "/" }))
                .toEqual({ exitCode: 0, stdout: "", stderr: "0 (0) @ 0,1 [0]compare: images too dissimilar 'search.pgm'\n" });
        } finally {
            filesystem.destroy();
        }
    });
}
