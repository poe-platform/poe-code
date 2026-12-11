import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI references.

    it.each([
        { opacity: "-50", alpha: "-0.25098", multiply: "-1", pixel: "d0502840" },
        { opacity: "0", alpha: "0", multiply: "1", pixel: "d0502800" },
        { opacity: "50", alpha: "0.25098", multiply: "1", pixel: "d0502840" },
        { opacity: "+50", alpha: "0.25098", multiply: "1", pixel: "d0502840" },
    ])(`preserves signed shadow opacity $opacity (sync)`, async ({ opacity, alpha, multiply, pixel }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "3x2", "xc:#507ba080", "-background", "#d05028", "-shadow", `${opacity}x0+0+0`,
            "-format", "%wx%h %g %[fx:p{0,0}.a]", "-write", "info:",
            "-channel", "A", "-evaluate", "multiply", multiply, "+channel", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(`3x2 3x2+0+0 ${alpha}`);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixel.repeat(6));
    });
