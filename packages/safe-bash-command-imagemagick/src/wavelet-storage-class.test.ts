import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it(`promotes indexed storage only after wavelet denoising (sync)`, async () => {
        const input = Buffer.concat([
            Buffer.from("P6\n5 3\n255\n"),
            Buffer.from(Array.from({ length: 15 }, (_, i) => [i * 17, (i * 47) % 256, 200 - i * 7]).flat())
        ]);
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", "-colors", "16", "-print", "%r|", "-wavelet-denoise", "20%", "-format", "%r", "info:"];
        let stdout = "", stderr = "";
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stderr).toBe("");
        // Native ImageMagick 7.1.2-35 Q16-HDRI.
        expect(stdout).toBe("PseudoClass sRGB |DirectClass sRGB ");
    });
