import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const option of ["-sigmoidal-contrast", "+sigmoidal-contrast"]) {
        for (const geometry of ["5x40%", "0", "%[fx:0]"]) {
            it.each(["before input", "empty group", "active image"])(`sync: ${option} ${geometry} with %s`, async location => {
                const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
                const original = new TextEncoder().encode("KEEP");
                const files = new Map([["a.ppm", input], ["out", original]]);

                const operation = [option, geometry];
                const args = [...(location === "before input" ? [...operation, "a.ppm"] : location === "empty group" ? ["a.ppm", "(", ...operation, ")"] : ["a.ppm", ...operation]), "-depth", "8", "rgb:out"];

                const result = runMagickCliSync(args, files);
                const output = files.get("out");
                if (location === "active image") {
                    expect(result.exitCode).toBe(0);
                    // Native ImageMagick:, depth 8 RGB.
                    expect(output).toEqual(Uint8Array.from(geometry !== "5x40%" ? [15, 80, 145, 17, 152, 231, 195, 208, 65] : option === "-sigmoidal-contrast" ? [11, 84, 177, 12, 186, 247, 227, 235, 63] : [20, 77, 121, 23, 126, 201, 160, 172, 66]));
                } else {
                    expect(result.exitCode).toBe(1);
                    expect(result.stderr).toContain(`no images found for operation '${option}'`);
                    expect(output).toEqual(original);
                }
            });
        }
    }
