import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const operator of ["-distort", "+distort"]) {
        it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])(`sync: ${operator} Barrel validates %i coefficients before writing`, async count => {
            const valid = [3, 4, 5, 6, 8, 10].includes(count);
            const coefficients = [0, 0, 0, 1, 0, 0, 0, 1, 2, 3, 4].slice(0, count).join(" ");
            const argv = ["-size", "3x3", "xc:red", operator, "Barrel", coefficients, "out.png"];
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["out.png", original]]);

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(valid ? 0 : 1);
            const output = files.get("out.png");
            if (valid) expect(output).not.toEqual(original);
            else {
                expect(result.stderr).toContain("Invalid Barrel arguments");
                expect(output).toEqual(original);
            }
        });
    }
