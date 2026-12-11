import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { offset: "%n", count: 2, x: 2 },
        { offset: "%[fx:n]", count: 2, x: 2 },
        { offset: "1", count: 2, x: 1 },
        { offset: "2", count: 2, x: 2 },
        { offset: "%n", count: 1, x: 1 },
        { offset: "%[fx:n]", count: 1, x: 1 },
        { offset: "%n", count: 3, x: 3 },
        { offset: "%[fx:n]", count: 3, x: 3 }
    ])(`expands shadow offset $offset with $count current images (sync)`, async ({ offset, count, x }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", original]]);

        const args = ["-size", "3x2", "xc:#5080c080", ...Array<string>(count - 1).fill("xc:blue"),
            "-background", "#d04020", "-shadow", `80x0+${offset}+1`, "-format", "%wx%h %g %[channels];", "info:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, String(result.stderr)).toBe(0);
        const output = files.get("/out")!;
        // Native ImageMagick 7.1.2-35 reports each frame with the same list-sized offset.
        expect(new TextDecoder().decode(output)).toBe(`3x2 ${3 + x}x3+${x}+1 srgba 4.0;`.repeat(count));
    });
