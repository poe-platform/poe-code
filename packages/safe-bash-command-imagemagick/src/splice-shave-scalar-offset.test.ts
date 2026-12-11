import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operation of ["-splice", "-shave"]) {
        for (const format of ["info", "rgba"]) {
            it.each(["2+1", "2-1", "2+0", "2+1+0", "2-1-0", "bad"])(`rejects ${operation} scalar offsets without overwriting ${format} output (sync): %s`, async geometry => {
                const original = new TextEncoder().encode("KEEP");
                const files = new Map([["/out", original]]);

                const argv = ["-size", "3x2", "xc:red", operation, geometry, "-format", "%wx%h", `${format}:/out`];

                const result = runMagickCliSync(argv, files);
                const output = files.get("/out");
                expect({ exitCode: result.exitCode, output }).toEqual({ exitCode: 1, output: original });
                expect(result.stderr).toContain(`invalid argument for option '${operation}'`);
            });
        }

        it.each([
            { geometry: "2", expected: operation === "-splice" ? "5x4" : "3x2" },
            { geometry: "2x1+1", expected: operation === "-splice" ? "5x3" : "3x4" },
            { geometry: "2x1-1", expected: operation === "-splice" ? "5x3" : "3x4" },
        ])(`accepts ${operation} scalar sizes and dimension pairs with offsets (sync): $geometry`, async ({ geometry, expected }) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["-size", operation === "-splice" ? "3x2" : "7x6", "xc:red", operation, geometry, "-format", "%wx%h", "info:/out"];

            const result = runMagickCliSync(argv, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("/out");
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }
