import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: average the palette in its working RGB space.

    for (const [space, pixel] of [["DisplayP3", "966a66ff"], ["Adobe98", "9e6365ff"], ["ProPhoto", "9f7165ff"], ["sRGB", "886464ff"]]) {
        for (const output of ["info", "rgba"]) {
            it(`quantizes ${space} working samples for ${output} output (sync)`, async () => {

                const files = new Map<string, Uint8Array>();
                const argv = ["xc:#34a05c", "xc:#dc276c", "+append", "-colorspace", space!, "+dither", "-colors", "1",
                    ...(output === "info" ? ["-format", "%[colorspace]"] : ["-colorspace", "sRGB", "-depth", "8"]), `${output}:/out`];

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const bytes = files.get("/out")!;
                expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex")).toBe(output === "info" ? space : pixel!.repeat(2));
            });
        }
    }
