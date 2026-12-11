import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-31 Q16-HDRI reference results, including alpha.

    for (const outputKind of ["pixels", "colorspace"] as const) {
        it.each([
            ["HSL", "sRGB", "ff424680"],
            ["Lab", "sRGB", "ff7e7380"],
            ["DisplayP3", "sRGB", "ff455680"],
            ["RGB", "sRGB", "00101980"],
            ["Gray", "Gray", "ffffff80"],
            ["LinearGray", "LinearGray", "00000080"],
            ["CMYK", "sRGB", "ff340080"],
        ])(`sync: %s threshold ${outputKind}`, async (space, expectedSpace, pixels) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

            const argv = ["xc:#34465880", "-colorspace", space, "-channel", expectedSpace === "sRGB" ? "R" : "RGB", "-threshold", "20%",
                ...(outputKind === "pixels" ? ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"]
                    : ["-format", "%[colorspace]|%r", "info:/out"])];

            let stderr = "";
            const result = runConvertCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("/out")!;
            expect(outputKind === "pixels" ? Buffer.from(output).toString("hex") : new TextDecoder().decode(output))
                .toBe(outputKind === "pixels" ? pixels : `${expectedSpace}|DirectClass ${expectedSpace} Alpha`);
        });
    }
