import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results for the issue's 5x4 PPM.

    it.each([["x", "1x1"], ["0x0", "1x1"], ["x!", "5x4"], ["x3", "4x3"]] as const)(
        `resolves liquid-rescale geometry %s (sync)`, async (geometry, shape) => {
            const input = Buffer.concat([Buffer.from("P6\n5 4\n255\n"), Buffer.from(Array.from({ length: 60 }, (_, i) => (i * 53 + 11) % 256))]);
            const files = new Map([["/im.ppm", input], ["/out", Buffer.from("KEEP")]]);

            const args = ["/im.ppm", "-liquid-rescale", geometry, "-format", "%wx%h,%Wx%H%X%Y,%r", "info:/out"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(`${shape},${shape}+0+0,DirectClass sRGB `);
        }
    );
