import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI PNG32 round trips, decoded with -depth 8 rgba:-.
import fixtures from "./unique-colors-cmyk-fixtures.json" with { type: "json" };
for (const fixture of fixtures)
for (const repeat of [false, true]) {
    it(`extracts ${fixture.name} CMYK palette in native order (sync, repeated=${repeat})`, async () => {
        const bytes = Buffer.from(fixture.input, "base64");
        const files = new Map([["/in.png", bytes]]);

        const args = ["/in.png", "-colorspace", "CMYK", "-unique-colors", ...(repeat ? ["-unique-colors"] : []), "-colorspace", "sRGB", "PNG32:/out.png"];
        {
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
        }
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([12, 1]);
        expect(Buffer.from(output.data).toString("hex")).toBe(fixture.expected);
    });
}
