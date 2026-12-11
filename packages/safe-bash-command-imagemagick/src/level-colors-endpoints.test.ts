import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { operator: "-level-colors", colors: "red,blue,green", expected: "f0f0ffff9191eeeeffffe7e73c3cffff4141" },
        { operator: "+level-colors", colors: "red,blue,bogus", expected: "f0f000009191eeee0000e7e73c3c00004141" },
        { operator: "-level-colors", colors: "red,blue", expected: "f0f0ffff9191eeeeffffe7e73c3cffff4141" },
        { operator: "+level-colors", colors: "red,blue", expected: "f0f000009191eeee0000e7e73c3c00004141" },
        { operator: "-level-colors", colors: "rgb(10,20,30),rgb(120,140,180)", expected: "0ba38000c444104affffffffffffffff3bbc" },
        { operator: "-level-colors", colors: "rgb(10,20,30),rgb(120,140,180),bogus,green", expected: "0ba38000c444104affffffffffffffff3bbc" },
        { operator: "-level-colors", colors: "red,blue,", expected: "f0f0ffff9191eeeeffffe7e73c3cffff4141" }
    ])(`sync: $operator '$colors' matches native endpoint bytes`, async ({ operator, colors, expected }) => {
        const files = new Map([
            ["a.ppm", new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n")],
            ["out", new TextEncoder().encode("KEEP")]
        ]);

        const args = ["a.ppm", operator, colors, "-endian", "MSB", "-depth", "16", "rgb:out"];

        const result = runMagickCliSync(args, files);
        expect.soft(result.exitCode).toBe(0);
        expect.soft(result.stdout).toBe("");
        expect.soft(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
