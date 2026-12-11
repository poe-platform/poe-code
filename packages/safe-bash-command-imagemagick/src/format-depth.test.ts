import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reports the explicit image depth.

    it.each([undefined, 5, 8, 12, 16])(`sync: formats xc image depth %s`, async depth => {

        const previous = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", previous]]);

        const argv = ["xc:#2060b080", ...(depth === undefined ? [] : ["-depth", String(depth)]), "-format", "%z", "info:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(String(depth ?? 16));
    });
