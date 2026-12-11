import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 ignores parentheses around extent dimensions.

    it.each(["(6)x5", "6x(5)", "(6)x(5)", "6x5"])(`reads parenthesized extent dimensions %s (sync)`, async geometry => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", sentinel]]);

        const argv = ["-size", "4x3", "xc:#4080c080", "-extent", geometry,
            "-format", "%wx%h %W,%H,%X,%Y", "info:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe("6x5 6,5,+0,+0");
    });
