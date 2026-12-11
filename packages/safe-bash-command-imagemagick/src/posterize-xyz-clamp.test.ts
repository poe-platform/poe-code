import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI bounds converted palette colors before arithmetic.

    it.each([
        { space: "XYZ", after: [], expected: "sRGB|0,1,1" },
        { space: "XYZ", after: [], coder: "rgb", expected: "00ffff" },
        { space: "XYZ", after: ["-evaluate", "Multiply", "0.5"], coder: "rgb", expected: "008080" },
        { space: "XYZ", after: ["-clamp", "-evaluate", "Multiply", "0.5"], coder: "rgb", expected: "008080" },
        { space: "HSL", after: [], expected: "sRGB|0.25,0.75,0.75" },
    ])(`sync: bounds $space posterization before $after ($expected)`, async ({ space, after, coder, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#4499aa", "-colorspace", space, "+dither", "-posterize", "3", ...after,
            ...(coder ? ["-depth", "8"] : ["-format", "%[colorspace]|%[fx:r],%[fx:g],%[fx:b]"]),
            `${coder ?? "info"}:/out`];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString(coder ? "hex" : "utf8")).toBe(expected);
    });
