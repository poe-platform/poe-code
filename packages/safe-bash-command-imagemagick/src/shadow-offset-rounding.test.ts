import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rounds exact half-pixel shadow offsets down.

    it.each([
        ["+0.5+1.5", "3x3+0+1"],
        ["-0.5-1.5", "2x0-1-2"],
        ["+0.4999+1.4999", "3x3+0+1"],
        ["+0.5001+1.5001", "4x4+1+2"],
        ["-0.4999-1.4999", "3x1+0-1"],
        ["-0.5001-1.5001", "2x0-1-2"],
        ["+0+1", "3x3+0+1"],
        ["-1-2", "2x0-1-2"],
    ])(`rounds shadow offsets %s with native geometry and alpha (sync)`, async (offset, page) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "3x2", "xc:#507ba080", "-background", "#d05028", "-shadow", `80x0${offset}`,
            "-format", "%wx%h %g %[fx:p{0,0}.a]", "info:"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(`3x2 ${page} 0.401569`);
    });
