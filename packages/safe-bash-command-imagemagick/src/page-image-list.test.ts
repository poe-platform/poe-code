import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const setting of [["-page"], ["-set", "option:page"]]) {
        it.each(["2x2+1+1", "%[fx:n]x2+1+1", "%[fx:u[1].w/3]x2+1+1"])(
            `sync, ${setting.join(" ")}: %s uses the current image list`, async (geometry) => {
            const input = Buffer.concat([Buffer.from("P6\n6 4\n255\n"), Buffer.from(Array.from({ length: 72 }, (_, i) => i))]);
            const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

            const args = ["/in.ppm", "+clone", ...setting, geometry, "-format", "%wx%h|%g\n", "info:"];

            const result = runMagickCliSync(args, files);
            expect({ ...result, stdout: result.stdout, stderr: result.stderr })
                .toEqual({ exitCode: 0, stdout: "6x4|2x2+1+1\n6x4|2x2+1+1\n", stderr: "" });
        });
    }
