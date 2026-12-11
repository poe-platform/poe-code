import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operation of ["-sample", "-scale", "-resize", "-thumbnail"]) {
        it.each([
            { geometry: "2:0", format: "rgb", expected: "KEEP", exitCode: 1 },
            { geometry: "0:2", format: "rgb", expected: "KEEP", exitCode: 1 },
            { geometry: "2:0", format: "info", expected: "KEEP", exitCode: 1 },
            { geometry: "0:2", format: "info", expected: "KEEP", exitCode: 1 },
            { geometry: "2:1", format: "info", expected: "5x3", exitCode: 0 },
            { geometry: "2x", format: "info", expected: "2x2", exitCode: 0 },
            { geometry: "x2", format: "info", expected: "3x2", exitCode: 0 },
        ])(`sync ${operation} $geometry preserves the destination on failure ($format)`, async ({ geometry, format, expected, exitCode }) => {
            const sentinel = new TextEncoder().encode("KEEP");
            const files = new Map([["/result", sentinel]]);

            const argv = ["-size", "5x4", "xc:red", operation, geometry, "-depth", "8", "-format", "%wx%h", `${format}:/result`];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(exitCode);
            const diagnostic = result.stderr;
            if (exitCode === 1) expect(diagnostic).toContain("negative or zero image size");
            else expect(diagnostic).toBe("");
            const output = files.get("/result")!;
            expect(output).toEqual(new TextEncoder().encode(expected));
        });
    }
