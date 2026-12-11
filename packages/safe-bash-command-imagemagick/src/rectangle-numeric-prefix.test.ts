import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI keeps the parsed dimension prefix.
const cases = [
    { operation: "-splice", geometry: "1x2e", expected: "4x4", warning: false },
    { operation: "-splice", geometry: "1x1\\", expected: "4x3", warning: false },
    { operation: "-chop", geometry: "1x2E", expected: "3x2", warning: true },
    { operation: "-chop", geometry: "1x1\\", expected: "2x1", warning: false },
    { operation: "-shave", geometry: "1x2e", expected: "3x2", warning: true },
    { operation: "-splice", geometry: "1x2e0", expected: "4x4", warning: false },
    { operation: "-splice", geometry: "1x1", expected: "4x3", warning: false },
    { operation: "-chop", geometry: "1x1", expected: "2x1", warning: false },
];

    it.each(cases)(`sync: preserves dimensions for $operation $geometry`, async ({ operation, geometry, expected, warning }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", keep]]);

        const argv = ["-size", "3x2", "xc:red", operation, geometry, "-format", "%wx%h", "info:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
        const diagnostic = result.stderr;
        if (warning) expect(diagnostic).toContain("geometry does not contain image");
        else expect(diagnostic).toBe("");
    });
