import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./posterize-riemersma-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: rgb.png [dither options] -posterize <levels> out.png.
// Every reference PNG was independently decoded with magick out.png -depth 8 rgba:-.

    it.each(fixtures.cases)(`sync: opaque posterize $levels levels, $mode dithering`, async ({ levels, options, rgba }) => {
        const input = Uint8Array.from(Buffer.from(fixtures.input, "base64"));

        const files = new Map([["in.png", input]]);

        const args = ["in.png", ...options, "-posterize", String(levels), "out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([7, 5]);
        expect(Buffer.from(output.data).toString("hex")).toBe(rgba);
    });
