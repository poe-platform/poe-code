import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7 rejects bare scalar dimensions with offsets, but accepts an x delimiter.

    for (const option of ["-sample", "-resize", "-scale", "-thumbnail", "-adaptive-resize"]) {
        it.each([
            ["2+1+2", undefined], ["2+0", undefined], ["2-1-2", undefined], ["2e+0+1+2", undefined],
            ["2x+1+2", "2x1"], ["2X-1-2", "2x1"], ["2", "2x1"],
            ["2e+0", "2x1"], ["2e-0", "2x1"], ["+1+2", "7x5"],
        ] as const)(`validates ${option} %s (sync)`, async (geometry, expected) => {
            const input = new TextEncoder().encode("P2\n7 5\n255\n" + Array.from({ length: 35 }, (_, i) => i + 1).join(" "));
            const files = new Map([["/in.pgm", input]]);

            const args = ["/in.pgm", option, geometry, "-format", "%wx%h", "info:"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(expected === undefined ? 1 : 0);
            expect(result.stdout).toBe(expected ?? "");
            if (expected === undefined) expect(result.stderr).toContain(`invalid argument for option '${option}'`);
            else expect(result.stderr).toBe("");
        });
    }
