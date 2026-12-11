import { expect, it } from "vitest";

import { runCompareCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: red/red/blue searched for blue/red.
const wide = new TextEncoder().encode("P3\n3 1\n255\n255 0 0 255 0 0 0 0 255\n");
const edge = new TextEncoder().encode("P3\n2 1\n255\n0 0 255 255 0 0\n");
const cases = [
    { options: [], exitCode: 1, warning: true },
    { options: ["-quiet"], exitCode: 1, warning: false },
    { options: ["-regard-warnings"], exitCode: 2, warning: true },
    { options: ["-quiet", "-regard-warnings"], exitCode: 2, warning: false },
    { options: ["-dissimilarity-threshold", "0.8", "-regard-warnings"], exitCode: 1, warning: false },
    { options: ["-quiet", "+quiet", "-regard-warnings"], exitCode: 2, warning: true },
    { options: ["-regard-warnings", "+regard-warnings"], exitCode: 1, warning: true }
];

    it.each(cases)(`honors dissimilarity warning options $options through sync`, async ({ options, exitCode, warning }) => {
        for (const output of ["null:", "diff.png"]) {
            const files = new Map([["wide.ppm", wide.slice()], ["edge.ppm", edge.slice()]]);

            const argv = ["-metric", "AE", "-subimage-search", ...options, "wide.ppm", "edge.ppm", output];

            const result = runCompareCliSync(argv, files);
            expect(result).toEqual({ exitCode, stdout: "", stderr: "1 (0.333333) @ 0,0 [0.333333]"
                + (warning ? "compare: images too dissimilar 'wide.ppm'\n" : "") });
            const names = [...files.keys()];
            expect(names.filter(name => name.startsWith("diff"))).toEqual(output === "null:" ? [] : ["diff-0.png", "diff-1.png"]);
        }
    });
