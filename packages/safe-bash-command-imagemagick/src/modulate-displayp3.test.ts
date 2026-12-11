import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference samples.

    for (const value of ["80,110,125", "100,100,100"]) {
        it.each([
            [["-channel", "R", "-separate", "-depth", "8", "gray:/out"], "41", "55"],
            [["-channel", "G", "-separate", "-depth", "8", "gray:/out"], "81", "9e"],
            [["-colorspace", "sRGB", "-depth", "8", "rgba:/out"], "21837e80", "34a05c80"],
            [["-format", "%[colorspace]", "info:/out"], "DisplayP3", "DisplayP3"],
        ] as const)(`sync: DisplayP3 modulation ${value}, %j`, async (outputArgs, adjusted, neutral) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#34a05c80", "-colorspace", "DisplayP3", "-modulate", value, ...outputArgs];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(outputArgs[0] === "-format" ? new TextDecoder().decode(output) : Buffer.from(output).toString("hex"))
                .toBe(value === "100,100,100" ? neutral : adjusted);
        });
    }
