import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const grouped of [false, true]) {
        it.each([
            { geometry: "2x0", borders: [2, 2] },
            { geometry: "%[fx:n]x0", borders: [2, 2] },
            { geometry: "%[fx:u[1].w/3]x0", borders: [2, 2] },
            { geometry: "%[fx:t+1]x0", borders: [1, 2] },
        ])(`sync, grouped=${grouped}: shaves $geometry using the current list`, async ({ geometry, borders }) => {
            const pixels = Uint8Array.from({ length: 72 }, (_, index) => index);
            const input = new Uint8Array([...new TextEncoder().encode("P6\n6 4\n255\n"), ...pixels]);
            for (const format of ["rgb", "info"]) {
                const files = new Map([["/in.ppm", input]]);

                const argv = [...(grouped ? ["-size", "1x1", "xc:red", "("] : []),
                    "/in.ppm", grouped ? "/in.ppm" : "+clone", "-shave", geometry,
                    ...(grouped ? [")", "-delete", "0"] : []),
                    "-depth", "8", "-format", "%wx%h;", `${format}:${"/out"}`];

                const result = runMagickCliSync(argv, files);
                expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
                const output = files.get("/out")!;
                if (format === "info") {
                    expect(new TextDecoder().decode(output)).toBe(borders.map(border => `${6 - border * 2}x4;`).join(""));
                } else {
                    const expected = borders.flatMap(border => Array.from({ length: 4 }, (_, row) =>
                        [...pixels.subarray((row * 6 + border) * 3, (row * 6 + 6 - border) * 3)]).flat());
                    expect(output).toEqual(Uint8Array.from(expected));
                }
            }
        });
    }
