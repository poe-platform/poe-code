import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete RGBA sequences, including transparent RGB.

    it.each(["HSL", "Lab", "XYZ", "HWB", "sRGB", "Gray", "CMYK"])(`sync preserves optimized alpha through %s to sRGB`, async (colorspace) => {

        const argv = ["xc:#2060b0", "xc:#2060b0", "-colorspace", colorspace,
            "-layers", "OptimizeTransparency", "-colorspace", "sRGB", "-depth", "8", "rgba:-"];

        const result = runConvertCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(output).toString("hex")).toBe(colorspace === "Gray" ? "585858ff58585800" : "2060b0ff2060b000");
    });
