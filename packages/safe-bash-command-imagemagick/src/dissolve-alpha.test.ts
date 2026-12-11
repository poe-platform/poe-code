import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results.

    it.each([
        { alphaOn: false, weights: "30x70", operation: "-composite", hex: "69646bff", channels: "srgb  3.0" },
        { alphaOn: false, weights: "100x100", operation: "-composite", hex: "c06020ff", channels: "srgb  3.0" },
        { alphaOn: true, weights: "30x70", operation: "-composite", hex: "69646bc9", channels: "srgba 4.0" },
        { alphaOn: false, weights: "30x70", operation: "-flatten", hex: "b89988af", channels: "srgba 4.0" }
    ])(`sync: $operation $weights with destination alpha=$alphaOn`, async ({ alphaOn, weights, operation, hex, channels }) => {
        for (const format of [false, true]) {

            const files = new Map<string, Uint8Array>();
            const argv = ["(", "xc:#336699", ...(alphaOn ? ["-alpha", "on"] : []), ")", "xc:#c06020",
                "-compose", "Dissolve", "-define", `compose:args=${weights}`, operation,
                ...(format ? ["-format", "%[channels]", "info:/out"] : ["-depth", "8", "rgba:/out"])];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString(format ? "utf8" : "hex")).toBe(format ? channels : hex);
        }
    });
