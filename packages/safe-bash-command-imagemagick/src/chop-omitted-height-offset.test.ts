import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2: an empty height before offsets uses the image height.

    it.each([
        ["3x+1+1", "info", "3x1"],
        ["3x+1+1", "gray", "002028"],
        ["3x+0+2", "info", "3x2"],
        ["3x+1-1", "info", "3x1"],
        ["3x5+1+1", "gray", "002028"],
        ["3x0+1+1", "gray", "00202830505860808890b0b8c0e0e8"],
        ["3x", "info", "3x5"],
    ] as const)(`resolves chop %s for %s output (sync)`, async (geometry, format, expected) => {
        const input = new Uint8Array([...new TextEncoder().encode("P5\n6 5\n255\n"), ...Array.from({ length: 30 }, (_, i) => i * 8)]);
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["in.pgm", input], ["out", sentinel]]);

        const args = ["in.pgm", "-chop", geometry, ...(format === "info" ? ["-format", "%wx%h"] : ["-depth", "8"]), `${format}:out`];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(format === "info" ? new TextDecoder().decode(output) : Buffer.from(output).toString("hex")).toBe(expected);
    });
