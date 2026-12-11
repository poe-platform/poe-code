import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./posterize-palette-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: input.png +dither -channel <channel> -posterize 3 +channel PNG32:out.png.
// Every reference PNG was independently decoded with magick out.png -depth 8 rgba:-.

    it.each(fixtures)(`sync: limits $name posterization to 27 colors with channel $channel`, async ({ input: encoded, channel, rgba, colors }) => {
        const input = Uint8Array.from(Buffer.from(encoded, "base64"));

        const files = new Map([["in.png", input]]);

        const args = ["in.png", "+dither", "-channel", channel, "-posterize", "3", "+channel", "PNG32:out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([12, 8]);
        const palette = new Set(Array.from({ length: output.width * output.height }, (_, i) => output.data.slice(i * 4, i * 4 + 4).join(",")));
        expect(palette.size).toBeLessThanOrEqual(27);
        expect(palette.size).toBe(colors);
        expect(Buffer.from(output.data).toString("hex")).toBe(rgba);
    });
