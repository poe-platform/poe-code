import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operation of ["-sample", "-scale", "-resize", "-thumbnail"]) {
        for (const grouped of [false, true]) {
            it.each([
                { geometry: "%[fx:t+2]x2!", expected: "2x2;3x2;" },
                { geometry: "%[fx:n+2]x2!", expected: "4x2;4x2;" },
                { geometry: "%[fx:u[1].w]x2!", expected: "5x2;5x2;" },
                { geometry: "%[fx:u[0].w+1]x2!", expected: "9x2;10x2;" },
                { geometry: "%[fx:w]x2!", expected: "8x2;5x2;" },
                { geometry: "4x2!", expected: "4x2;4x2;" },
            ])(`sync ${operation}, grouped=${grouped}: resolves $geometry against the current list`, async ({ geometry, expected }) => {
                const input = Uint8Array.from({ length: 48 * 3 }, (_, i) => Math.floor(i / 3) + 1);
                const files = new Map([["/in.rgb", input]]);

                const argv = [...(grouped ? ["-size", "1x1", "xc:red", "("] : []),
                    "-size", "8x6", "-depth", "8", "rgb:/in.rgb", "-size", "5x2", "xc:blue", operation, geometry,
                    ...(grouped ? [")", "-delete", "0"] : []), "-format", "%wx%h;", "info:/out"];

                const result = runMagickCliSync(argv, files);
                expect(result.stderr).toBe("");
                expect(result.exitCode).toBe(0);
                const output = files.get("/out")!;
                expect(new TextDecoder().decode(output)).toBe(expected);
            });
        }
    }
