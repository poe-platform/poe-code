import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operation of ["+smush", "-smush"]) {
        it.each([
            { name: "first image units", input: ["xc:red", "-set", "units", "PixelsPerInch", "xc:blue"], units: "PixelsPerInch", density: "72,72" },
            { name: "first image centimeter units", input: ["xc:red", "-set", "units", "PixelsPerCentimeter", "xc:blue"], units: "PixelsPerCentimeter", density: "28.346456692913385,28.346456692913385" },
            { name: "different second image units", input: ["xc:red", "-set", "units", "PixelsPerInch", "(", "xc:blue", "-set", "units", "PixelsPerCentimeter", ")"], units: "PixelsPerInch", density: "72,72" },
            { name: "only second image units", input: ["xc:red", "(", "xc:blue", "-set", "units", "PixelsPerInch", ")"], units: "Undefined", density: "72,72" },
            { name: "single image units", input: ["xc:red", "-set", "units", "PixelsPerInch"], units: "PixelsPerInch", density: "72,72" },
            { name: "persistent units option", input: ["xc:red", "-units", "PixelsPerInch", "xc:blue"], units: "PixelsPerInch", density: "72,72" },
            { name: "explicit resolution", input: ["xc:red", "-density", "144x90", "-set", "units", "PixelsPerInch", "xc:blue"], units: "PixelsPerInch", density: "144,90" },
        ])(`sync ${operation}: preserves $name`, async ({ input, units, density }) => {
            const argv = [...input, operation, "0", "-format", "%U|%[units]|%x,%y", "info:"];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(`${units}|${units}|${density}`);
        });
    }
