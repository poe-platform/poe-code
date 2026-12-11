import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a colon makes the first pair a ratio;
// the third field supplies the x offset while omitted y stays at four.

    it.each([
        ["80x2:3", "8x8+1+2"],
        ["80:2:3", "8x8+1+2"],
        ["80x2:5", "10x8+3+2"],
        ["80:2:5", "10x8+3+2"],
        ["80X2:3", "8x8+1+2"],
        ["80x0x2:3", "8x8+1+2"],
        ["80,2:3", "8x8+1+2"],
        ["80/2:3", "8x8+1+2"],
        ["80x2:3e+0", "8x8+1+2"],
        ["80x2:-3", "2x8-5+2"],
        ["80x2:3+4", "8x8+1+2"],
        ["80:2:3:4", "8x8+1+2"],
        ["80x2+3:4", "8x8+1+2"],
        ["80:2+1+2", "6x6-1+0"],
        ["40x1+3+4", "8x8+1+2"],
        ["40x1+5+4", "10x8+3+2"],
    ])(`preserves ratio shadow opacity and third-field offsets for %s (sync)`, async (geometry, page) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "3x2", "xc:#507ba080", "-background", "#d05028", "-shadow", geometry!,
            "-format", "%wx%h %g %[fx:p{2,2}.a]", "info:"];

        let stdout = "", stderr = "";
        const result = runMagickCliSync(argv, files);
        if (typeof result.stdout === "string") stdout = result.stdout;
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(stdout).toBe(`7x6 ${page} 0.086312`);
    });
