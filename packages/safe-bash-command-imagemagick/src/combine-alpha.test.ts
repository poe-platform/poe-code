import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const colors = ["#10203080", "#50708090", "#91a3b4a0", "#c2d3e4b0"];
// ImageMagick 7.1.2-35 Q16-HDRI: the fourth plane replaces the first image's alpha.
const expected = ["1e203080", "1e6a3080", "1e6aa080", "1e6aa0d1"];

    it.each([1, 2, 3, 4])(`sync: preserves or replaces alpha with %i planes`, async count => {
        const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);

        const args = [...colors.slice(0, count).map(color => `xc:${color}`), "-combine", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected[count - 1]);
    });
