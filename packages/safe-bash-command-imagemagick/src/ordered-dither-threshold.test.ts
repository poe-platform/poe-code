import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";
import fixtures from "./ordered-dither-threshold-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, RGB8 input and PNG32 output decoded to RGBA8.
// The half-level serializes to 128, but remains exactly 50% before thresholding.

    it.each(fixtures.cases)(`sync: preserves intermediate dither levels for $args`, async ({ args, rgba }) => {
        const input = Buffer.from(fixtures.source, "base64");
        const files = new Map<string, Uint8Array>([["/in.png", input]]);

        const argv = ["/in.png", ...args, "PNG32:/out.png"];

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([8, 8]);
        expect(Buffer.from(output.data).toString("base64")).toBe(rgba);
    });
