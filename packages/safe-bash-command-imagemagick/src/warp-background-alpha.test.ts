import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick: translucent backgrounds activate alpha even with edge virtual pixels.
const input = Buffer.concat([Buffer.from("P6\n7 5\n255\n"), Buffer.from(Array.from({ length: 105 }, (_, i) => (i * 41 + 51) % 256))]);

    for (const background of ["none", "#ff000080", "white"]) {
        for (const operation of [[], ["-swirl", "135"], ["-swirl", "1.5"], ["-implode", "1.5"]]) {
            it(`sync: ${background} ${operation.join(" ")} alpha traits and negate`, async () => {
                const active = background !== "white" && operation.length > 0;
                for (const format of [true, false]) {

                    const files = new Map([["/input.ppm", input]]);

                    const destination = "/out";
                    const argv = ["/input.ppm", "-background", background, ...operation,
                        ...(format ? ["-format", "%A:%[opaque]", `info:${destination}`]
                            : ["-channel", "A", "-negate", "+channel", "-depth", "8", `rgba:${destination}`])];

                    const result = runMagickCliSync(argv, files);
                    expect(result.exitCode).toBe(0);
                    expect(result.stderr).toBe("");
                    const output = Buffer.from(files.get("/out")!);
                    if (format) expect(output.toString()).toBe(`${active ? "Blend" : "Undefined"}:True`);
                    else {
                        expect(output.length).toBe(7 * 5 * 4);
                        expect(new Set(output.filter((_, i) => i % 4 === 3))).toEqual(new Set([active ? 0 : 255]));
                    }
                }
            });
        }
    }
