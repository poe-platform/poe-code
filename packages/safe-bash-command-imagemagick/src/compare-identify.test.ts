import { expect, it } from "vitest";
import { runCompareCliSync } from "./index.js";

const bytes = new TextEncoder().encode("P3\n2 1\n255\n40 80 120 160 200 240\n");

    it(`reports each compare operand on stdout only with -identify (sync)`, async () => {

        const files = new Map([["a.ppm", bytes]]);
        for (const identify of [false, true]) {
            const argv = ["-metric", "RMSE", ...(identify ? ["-identify"] : []), "a.ppm", "a.ppm", "null:"];

            const result = runCompareCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("0 (0)");
            if (identify) {
                const lines = result.stdout.trimEnd().split("\n");
                expect(lines).toHaveLength(2);
                for (const line of lines) expect(line.startsWith("a.ppm[0] PPM 2x1 2x1+0+0 8-bit sRGB 33B ")).toBe(true);
            } else expect(result.stdout).toBe("");
        }
    });
