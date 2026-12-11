import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI keeps negative levels and truncates their division.

    it.each([
        { subtract: "70%", dither: false, after: [], expected: "-0.32354,-0.260795,-0.135305" },
        { subtract: "70%", dither: true, after: [], expected: "0,0,0" },
        { subtract: "70%", dither: true, after: ["-evaluate", "add", "50%"], coder: "rgb", expected: "808080" },
        { subtract: "200%", dither: true, after: [], expected: "-1.33333,-1.33333,-1.33333" },
    ])(`sync: subtract $subtract, dither=$dither, after=$after ($expected)`, async ({ subtract, dither, after, coder, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#607090", "-evaluate", "subtract", subtract,
            ...(dither ? ["-ordered-dither", "o4x4,4"] : []), ...after,
            ...(coder ? ["-depth", "8"] : ["-format", "%[fx:r],%[fx:g],%[fx:b]"]),
            `${coder ?? "info"}:/out`];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString(coder ? "hex" : "utf8")).toBe(expected);
    });
