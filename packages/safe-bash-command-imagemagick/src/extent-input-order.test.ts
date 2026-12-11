import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([true, false])(`requires an input before extent (beforeInput=%s, sync)`, async (beforeInput) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", keep]]);

        const input = ["-size", "4x3", "xc:#4080c080"], extent = ["-extent", "6x5"];
        const args = [...(beforeInput ? [...extent, ...input] : [...input, ...extent]), "-format", "%wx%h %W,%H,%X,%Y", "info:/out"];

        const result = runMagickCliSync(args, files);
        const output = files.get("/out")!;
        expect(result.exitCode).toBe(beforeInput ? 1 : 0);
        if (beforeInput) expect(result.stderr).toContain("no images found for operation '-extent'");
        else expect(result.stderr).toBe("");
        expect(new TextDecoder().decode(output)).toBe(beforeInput ? "KEEP" : "6x5 6,5,+0,+0");
    });
