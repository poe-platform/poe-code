import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { color: "#406496", factor: "5", clamp: false, expected: "Palette|1.2549|1.96078|2.94118" },
        { color: "#406496", factor: "5", clamp: true, expected: "Bilevel|1|1|1" },
        { color: "#406496", factor: "-1", clamp: false, expected: "Palette|-0.25098|-0.392157|-0.588235" },
        { color: "#406496", factor: "-1", clamp: true, expected: "Bilevel|0|0|0" },
        { color: "white", factor: "2", clamp: false, expected: "Grayscale|2|2|2" },
    ])(`sync: $color multiply $factor clamp=$clamp`, async ({ color, factor, clamp, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [`xc:${color}`, "-evaluate", "multiply", factor, ...(clamp ? ["-clamp"] : []), "-format", "%[type]|%[fx:r]|%[fx:g]|%[fx:b]", "info:"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
