import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves source gamma when replacing the canvas.

    it.each([
        { geometry: undefined, gamma: "0.8", expected: "0.8" },
        { geometry: "4x3", gamma: "0.8", expected: "0.8" },
        { geometry: "6x5", gamma: "0.8", expected: "0.8" },
        { geometry: "2x2", gamma: "0.8", expected: "0.8" },
        { geometry: "6x5+99+99", gamma: "0.8", expected: "0.8" },
        { geometry: "6x5", gamma: "0", expected: "0" },
        { geometry: "6x5", gamma: undefined, expected: "0.454545" },
    ])(`preserves gamma $gamma through extent $geometry (sync)`, async ({ geometry, gamma, expected }) => {
        const seed = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", seed]]);

        const argv = ["-size", "4x3", "xc:#4080c080", ...(gamma === undefined ? [] : ["-set", "gamma", gamma]),
            ...(geometry ? ["-extent", geometry] : []), "-format", "%[gamma]", "info:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
