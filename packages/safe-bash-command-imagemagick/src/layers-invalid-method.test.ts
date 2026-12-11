import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each(["not-a-method", "deconstruct", "mosaic", "merge"])(`handles -layers %s (sync)`, async method => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n3 2\n255\n"), ...Array.from({ length: 18 }, (_, i) => (i + 1) * 10)]);
        const files = new Map([["in.ppm", input]]);

        const args = ["in.ppm", "-layers", method, "-format", "%wx%h", "info:"];

        const result = runConvertCliSync(args, files);
        const valid = method === "mosaic" || method === "merge";
        expect(result).toMatchObject({
            exitCode: valid ? 0 : 1,
            stdout: valid ? "3x2" : "",
            stderr: valid ? "" : `magick: UnrecognizedLayerMethod '-layers' '${method}'\n`
        });
    });
