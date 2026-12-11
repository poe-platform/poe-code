import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI leaves scalar area geometry with offsets unchanged.
const pixels = Uint8Array.from({ length: 36 }, (_, index) => index * 7);
const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), pixels]);

    for (const output of ["info", "rgb"] as const) {
        it.each([
            ["1@+1+1", false], ["1+1+1@", false], ["1@+0+0", false],
            ["1@-1-1", false], ["1@+1", false], ["1e+0@+1+1", false],
            ["1@", true], ["1x1+1+1", true], ["1x1@+1+1", true],
        ] as const)(`preserves scalar area offsets in shave %s (sync, ${output})`, async (geometry, cropped) => {
            const files = new Map([["/grid.ppm", input]]);

            const args = ["/grid.ppm", "-shave", geometry, "-depth", "8", "-format", "%wx%h", `${output}:/out`];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const bytes = files.get("/out")!;
            if (output === "info") expect(new TextDecoder().decode(bytes)).toBe(cropped ? "2x1" : "4x3");
            else expect(new Uint8Array(bytes)).toEqual(cropped ? pixels.slice(15, 21) : pixels);
        });
    }
