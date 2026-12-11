import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["80x0x2+1+2", "11x10 8x8-3-2 0.000583118"],
        ["80x0X2+1+2", "11x10 8x8-3-2 0.000583118"],
        ["80x2+1+2", "11x10 8x8-3-2 0.000583118"],
    ])(`matches native hexadecimal shadow sigma %s (sync)`, async (geometry, expected) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["-size", "3x2", "xc:#507ba080", "-background", "#d05028", "-shadow", geometry!, "-format", "%wx%h %g %[fx:p{0,0}.a]", "info:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
