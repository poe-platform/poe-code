import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: each CMYK tuple repeats across both output rows.
const expected = "002bea0f002bea0fc68e006fc68e006f002bea0f002bea0fc68e006fc68e006f";

    it.each(["-sample", "-scale"])(`preserves every CMYK channel when doubling dimensions with %s (sync)`, async option => {
        const argv = ["xc:#f0c814", "xc:#204090", "+append", "-colorspace", "CMYK", option, "200%", "-depth", "8", "cmyk:-"];

        const chunks: Uint8Array[] = [];
        let stderr = "";

        {
            const result = runMagickCliSync(argv, new Map());
            expect(result.exitCode).toBe(0);
            stderr = result.stderr;
            chunks.push(result.stdoutBytes!);
        }
        expect(stderr).toBe("");
        expect(Buffer.concat(chunks).toString("hex")).toBe(expected);
    });
