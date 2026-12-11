import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["80,0+1+2", "3x2 4x4+1+2 srgba 4.0;"],
        ["80/0+1+2", "3x2 4x4+1+2 srgba 4.0;"],
        ["80:2+1+2", "7x6 6x6-1+0 srgba 4.0;"],
        ["80x0+1+2,3", "3x2 4x4+1+2 srgba 4.0;"],
        ["80x0+1+2", "3x2 4x4+1+2 srgba 4.0;"],
        ["40x1+1+2", "7x6 6x6-1+0 srgba 4.0;"],
    ])(`matches native shadow geometry %s (sync)`, async (geometry, expected) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["-size", "3x2", "xc:#5080c080", "-background", "#d04020", "-shadow", geometry!, "-format", "%wx%h %g %[channels];", "info:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
