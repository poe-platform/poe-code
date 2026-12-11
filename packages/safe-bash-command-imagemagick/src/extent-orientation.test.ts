import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Reported ImageMagick 7.1.2-35 Q16-HDRI results, including no-extent controls.

    it.each([
        { geometry: "6x5", autoOrient: false, expected: "RightTop" },
        { geometry: "6x5", autoOrient: true, expected: "5x6 5,6,+0,+0" },
        { geometry: "4x3", autoOrient: false, expected: "RightTop" },
        { geometry: undefined, autoOrient: false, expected: "RightTop" },
        { geometry: undefined, autoOrient: true, expected: "3x4 3,4,+0,+0" },
        { geometry: "4x3", autoOrient: true, expected: "3x4 3,4,+0,+0" },
        { geometry: "6x5+99+99", autoOrient: false, expected: "RightTop" },
    ])(`preserves orientation through extent $geometry, auto-orient=$autoOrient (sync)`, async ({ geometry, autoOrient, expected }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", keep]]);

        const args = ["-size", "4x3", "xc:#4080c080", "-orient", "RightTop",
            ...(geometry ? ["-extent", geometry] : []), ...(autoOrient ? ["-auto-orient"] : []),
            "-format", autoOrient ? "%wx%h %W,%H,%X,%Y" : "%[orientation]", "info:/out"];

        const result = runMagickCliSync(args, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
