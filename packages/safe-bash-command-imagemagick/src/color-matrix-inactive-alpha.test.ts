import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8 output after reactivation.
const matrices = [
    { name: "alpha to red", matrix: "5x1: 0 0 0 0 1", expected: "80406080", off: "00406000" },
    { name: "red to alpha", matrix: "5x5: 1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0 1 0 0 0 0", expected: "20406020", off: "20406000" },
];

    for (const alpha of ["active", "Deactivate", "Discrete", "Off"]) {
        it.each(matrices)(`sync: color matrix copies $name with ${alpha} alpha`, async ({ matrix, expected, off }) => {
            const argv = ["xc:#20406080", ...(alpha === "active" ? [] : ["-alpha", alpha]),
                "-color-matrix", matrix, "-alpha", "activate", "-depth", "8", "rgba:-"];

            const result = runMagickCliSync(argv, new Map());
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(Buffer.from(result.stdoutBytes ?? result.stdout).toString("hex")).toBe(alpha === "Off" ? off : expected);
        });
    }
