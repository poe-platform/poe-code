import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick PNG32 round trips, decoded with -depth 8 rgba:-.
import fixture from "./unique-colors-hue-fixtures.json" with { type: "json" };

for (const { space, expected } of fixture.cases) {
    it(`extracts ${space} palette after conversion to sRGB in native order (sync)`, async () => {
        const bytes = Buffer.from(fixture.input, "base64");
        const files = new Map([["/in.png", bytes]]);

        const args = ["/in.png", "-colorspace", space, "-unique-colors", "-colorspace", "sRGB", "PNG32:/out.png"];
        {
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
        }
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([expected.length / 4, 1]);
        expect(Array.from(output.data)).toEqual(expected);
    });
}
