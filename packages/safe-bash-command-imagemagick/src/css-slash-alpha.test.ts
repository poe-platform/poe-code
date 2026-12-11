import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// CSS slash alpha must agree with the existing comma syntax in every execution path.

    it.each([
        ...["rgb(10 20 30 / 50%)", "rgba(10 20 30 / 50%)", "rgb(10 20 30/0.5)", "srgb(10 20 30 / 50%)", "srgba(10 20 30 / 50%)", "rgba(10,20,30,0.5)"].map(color => ({
            args: [`xc:${color}`], expected: "srgba(10,20,30,0.5)|srgba 4.0"
        })),
        { args: ["xc:rgb(10 20 30 / 100%)"], expected: "srgba(10,20,30,1)|srgba 4.0" },
        { args: ["xc:rgb(10 20 30)"], expected: "srgb(10,20,30)|srgb  3.0" },
        ...["rgb(255 0 0 / 50%)", "rgba(255 0 0 / 50%)", "rgba(255,0,0,0.5)"].map(color => ({
            args: ["-size", "2x1", "xc:white", "-fill", color, "-draw", "point 0,0"],
            expected: "srgba(255,128,128,1)|srgba 4.0"
        }))
    ])(`sync: $args`, async ({ args, expected }) => {
        const argv = [...args, "-format", "%[pixel:p{0,0}]|%[channels]", "info:"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
