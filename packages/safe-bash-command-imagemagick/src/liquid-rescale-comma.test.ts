import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 with LQR: comma geometry needs ! and keeps the input dimensions.

    it.each([
        ["4,3!", 0, "5x4,5x4+0+0,DirectClass sRGB "],
        ["4,3", 1, "KEEP"],
        ["4x3!", 0, "4x3,4x3+0+0,DirectClass sRGB "],
    ] as const)(`handles liquid-rescale geometry %s (sync)`, async (geometry, exitCode, expected) => {
        const input = Buffer.concat([Buffer.from("P6\n5 4\n255\n"), Buffer.from(Array.from({ length: 60 }, (_, i) => (i * 53 + 11) % 256))]);
        const files = new Map<string, Uint8Array>([["/im.ppm", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/im.ppm", "-liquid-rescale", geometry, "-format", "%wx%h,%Wx%H%X%Y,%r", "info:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(exitCode);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString()).toBe(expected);
    });
