import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI uses the shaved raster for both
// page dimensions when either original page dimension is zero.

    it.each([
        { page: "0x9-1+0", shave: "1x1", flatten: false, expected: "3x2:3x2-1+0" },
        { page: "0x9-1+0", shave: "1x1", flatten: true, expected: "3x2" },
        { page: "8x0-2-3", shave: "2x0", flatten: false, expected: "1x4:1x4-2-3" },
        { page: "8x9-2-3", shave: "2x0", flatten: false, expected: "1x4:4x9-2-3" },
    ])(`shaves page $page with $shave, flatten=$flatten (sync)`, async ({ page, shave, flatten, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "5x4", "xc:red", "-repage", page, "-shave", shave,
            ...(flatten ? ["-background", "black", "-flatten"] : []),
            "-format", flatten ? "%wx%h" : "%wx%h:%g", "info:-"];

        const result = runMagickCliSync(args, files);
        expect({ ...result, stdout: result.stdout, stderr: result.stderr })
            .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
