import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: later images see earlier framed images.

    for (const grouped of [false, true]) {
        it.each([
            { geometry: "%[fx:u[0].w]x2", expected: "9x6|9x6+0+0;23x5|23x5+0+0;" },
            { geometry: "%[fx:u[1].w]x2", expected: "13x6|13x6+0+0;15x5|15x5+0+0;" },
            { geometry: "%[fx:t+2]x2", expected: "7x6|7x6+0+0;11x5|11x5+0+0;" },
            { geometry: "%[fx:n+2]x2", expected: "11x6|11x6+0+0;13x5|13x5+0+0;" },
            { geometry: "%[fx:w]x%[fx:h]", expected: "9x6|9x6+0+0;15x3|15x3+0+0;" },
            { geometry: "4x3", expected: "11x8|11x8+0+0;13x7|13x7+0+0;" },
        ])(`sync, grouped=${grouped}: expands frame $geometry against the current list`, async ({ geometry, expected }) => {
            const input = Uint8Array.from({ length: 18 }, (_, i) => i + 1);
            const files = new Map([["/in.rgb", input]]);

            const argv = [...(grouped ? ["-size", "1x1", "xc:blue", "("] : []),
                "-size", "3x2", "-depth", "8", "rgb:/in.rgb", "-size", "5x1", "xc:red", "-frame", geometry,
                ...(grouped ? [")", "-delete", "0"] : []), "-format", "%wx%h|%g;", "info:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }
