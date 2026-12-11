import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI on 64-bit Linux.

    it.each([
        ["1x3+2+1", "3x1 1.8446744073709552e+19,1,+2,+1"],
        ["3x1+2+1", "3x1 1,1.8446744073709552e+19,+2,+1"],
        ["2x2+0+0", "3x1 0,0,+0,+0"],
        ["9x7+2+1", "3x1 7,5,+2,+1"],
    ])(`formats shaved page dimensions for %s (sync)`, async (page, expected) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", keep]]);

        const args = ["-size", "5x3", "xc:blue", "-repage", page, "-shave", "1x1", "-format", "%wx%h %W,%H,%X,%Y", "info:/out"];

        const result = runMagickCliSync(args, files);
        expect({ ...result, stdout: result.stdout, stderr: result.stderr })
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
