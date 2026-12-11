import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: explicit zero axes differ from omitted axes.

    for (const operation of ["-sample", "-scale", "-resize", "-thumbnail"]) {
        it.each([
            ["2x0@", "1x1", 1],
            ["0x2@", undefined, 0],
            ["2@", "2x1", 2],
            ["2x@", "2x1", 2],
            ["2x0", "1x1", 1],
            ["2x1@", "1x1", 1],
            ["0@", undefined, 0],
            ["0x0@", undefined, 0],
            ["x2@", undefined, 0],
            ["2x0@!", "2x1", 2],
            ["2x0@<", "2x1", 2],
        ] as const)(`${operation} %s preserves native area dimensions and output (sync)`, async (geometry, dimensions, pixels) => {
            for (const raw of [false, true]) {
                const keep = Buffer.from("KEEP");
                const files = new Map([["/result", keep]]);

                const args = ["-size", "5x4", "xc:red", operation, geometry,
                    ...(raw ? ["-depth", "8", "rgb:/result"] : ["-format", "%wx%h", "info:/result"])];

                const result = runMagickCliSync(args, files);
                const output = files.get("/result")!;
                expect(result.exitCode, result.stderr).toBe(dimensions === undefined ? 1 : 0);
                if (dimensions === undefined) {
                    expect(result.stderr).toContain("negative or zero image size");
                    expect([...output]).toEqual([...keep]);
                } else {
                    expect(result.stderr).toBe("");
                    expect([...output]).toEqual(raw
                        ? Array.from({ length: pixels }, () => [255, 0, 0]).flat()
                        : [...Buffer.from(dimensions)]);
                }
            }
        });
    }
