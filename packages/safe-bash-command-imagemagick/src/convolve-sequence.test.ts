import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const blur = "3x1:0.25,0.5,0.25";

it.each([
    { operation: ["-morphology", "Convolve", `${blur};${blur}`], expected: [16, 64, 96, 64, 16] },
    { operation: ["-morphology", "Correlate", `${blur};${blur}`], expected: [16, 64, 96, 64, 16] },
    { operation: ["-convolve", `${blur};${blur}`], expected: [16, 64, 96, 64, 16] },
    { operation: ["-morphology", "Convolve", "3x1:1,0,0;3x1:0,0,1"], expected: [0, 0, 255, 0, 0] },
    { operation: ["-morphology", "Convolve", blur], expected: [0, 64, 128, 64, 0] },
    { operation: ["-morphology", "Convolve:2", blur], expected: [16, 64, 96, 64, 16] },
    { operation: ["-morphology", "Convolve", blur, "-morphology", "Convolve", blur], expected: [16, 64, 96, 64, 16] },
])(`applies numeric kernel sequences (sync): $operation`, async ({ operation, expected }) => {
    // Complete RGB output from native ImageMagick 7.1.2-35 Q16-HDRI.
    const args = ["-size", "5x1", "xc:black", "-fill", "white", "-draw", "point 2,0",
        "-virtual-pixel", "edge", ...operation, "-depth", "8", "rgb:-"];

    const stdout: number[] = [];

    const result = runMagickCliSync(args, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
        ? [...result.stdoutBytes] : stdout).toEqual(expected.flatMap(value => [value, value, value]));
});
