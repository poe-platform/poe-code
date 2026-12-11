import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI resets gamma only when converting to sRGB.

    for (const space of ["HSL", "CMYK", "Lab", "sRGB"]) {
        for (const convert of [false, true]) {
            it.each([
                { options: ["-set", "gamma", "0.8"], gamma: "0.8" },
                { options: ["-gamma", "2"], gamma: "0.909091" },
            ])(`sync: ${space}, convert=${convert}, $options gamma metadata`, async ({ options, gamma }) => {
                const args = ["xc:#4080c080", "-colorspace", space, ...options,
                    ...(convert ? ["-colorspace", "sRGB"] : []), "-format", "%[gamma]", "info:/out"];

                const files = new Map<string, Uint8Array>();

                const result = runMagickCliSync(args, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const output = files.get("/out")!;
                expect(new TextDecoder().decode(output)).toBe(convert && space !== "sRGB" ? "0.454545" : gamma);
            });
        }
    }
