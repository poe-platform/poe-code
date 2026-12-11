import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./ordered-dither-depth-fixtures.json" with { type: "json" };

// Original RGBA16 reproduction; expected samples decoded from native
// ImageMagick 7.1.2-31 Q16-HDRI PNG64 output as big-endian RGBA16.

    it.each(fixtures.cases)(`sync: preserves 16-bit ordered dither samples for $args`, async ({ args, expected }) => {
        const input = Buffer.from(fixtures.input, "base64");
        const files = new Map<string, Uint8Array>([["in.png", input]]);

        const argv = ["in.png", ...args, "PNG64:out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data16!]).toEqual(expected);
    });
