import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: -size 5x3 gradient:#103050-#d0b090 -shear GEOMETRY.
const cases = [
    ...["20x+30", "20X+30", "(20x+30)", "20x +30", "20x+0", "20x+90", "20x"].map(geometry => ({
        geometry, dimensions: "6x4", hash: "3e4f7441902ea5d56b898f839df3c9817ead5739ab386ae08bed764171458c08"
    })),
    ...["20x30", "20,+30", "20/+30"].map(geometry => ({
        geometry, dimensions: "6x5", hash: "5a8bb07fa7b65f0686b170ceffdcc659e04e524f557013f8a83408c2208d49da"
    })),
    { geometry: "20x-30", dimensions: "6x7", hash: "1e546f0343b72665a6aeb5a5a7ac8d5878bbad9943de7a6d09701b0f955049e3" }
];

    it.each(cases)(`sync: matches native shear geometry $geometry`, async ({ geometry, dimensions, hash }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "5x3", "gradient:#103050-#d0b090", "-shear", geometry,
            "-format", "%wx%h", "-write", "info:/dimensions.txt", "-depth", "8", "rgb:/out.rgb"];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const metadata = files.get("/dimensions.txt")!;
        const raster = files.get("/out.rgb")!;
        expect.soft(new TextDecoder().decode(metadata)).toBe(dimensions);
        expect(createHash("sha256").update(raster).digest("hex")).toBe(hash);
    });
